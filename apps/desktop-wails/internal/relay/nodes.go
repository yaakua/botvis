package relay

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	ModeAuto   = "auto"
	ModeManual = "manual"

	NodeStatusOnline  = "online"
	NodeStatusOffline = "offline"
	NodeStatusUnknown = "unknown"

	defaultProbeTimeout = 3 * time.Second
)

// RelayNode describes one regional Botvis public relay node and its latest probe status.
type RelayNode struct {
	ID        string `json:"id"`
	Region    string `json:"region"`
	Label     string `json:"label"`
	URL       string `json:"url"`
	LatencyMs *int64 `json:"latencyMs"`
	Status    string `json:"status"`
}

// RemoteStatus is the unified status payload returned by GET /api/botvis/v1/remote/status.
// It includes both the multi-region frontend contract and backward-compatible domain.RelayStatus fields.
type RemoteStatus struct {
	Enabled        bool        `json:"enabled"`
	Mode           string      `json:"mode"`
	SelectedRegion string      `json:"selectedRegion"`
	CustomURL      string      `json:"customUrl,omitempty"`
	ActiveNode     *RelayNode  `json:"activeNode"`
	Nodes          []RelayNode `json:"nodes"`
	PublicURL      *string     `json:"publicUrl"`
	MachineID      string      `json:"machineId"`
	Connected      bool        `json:"connected"`
	Error          *string     `json:"error"`

	// Backward-compatible fields from domain.RelayStatus.
	Linked            bool    `json:"linked"`
	Status            string  `json:"status"`
	RelayURL          *string `json:"relayUrl,omitempty"`
	LastHeartbeatAt   *string `json:"lastHeartbeatAt,omitempty"`
	LastError         *string `json:"lastError,omitempty"`
	ActiveClientCount int     `json:"activeClientCount"`
}

// SelectRelayInput is the request payload for POST /api/botvis/v1/remote/relay/select.
type SelectRelayInput struct {
	Mode      string `json:"mode"`
	Region    string `json:"region"`
	CustomURL string `json:"customUrl,omitempty"`
	Enabled   *bool  `json:"enabled,omitempty"`
}

// ProbeResult is the response payload for POST /api/botvis/v1/remote/relay/probe.
type ProbeResult struct {
	Nodes             []RelayNode `json:"nodes"`
	RecommendedRegion string      `json:"recommendedRegion"`
	ActiveNode        *RelayNode  `json:"activeNode"`
	ProbedAt          string      `json:"probedAt"`
}

// DefaultRelayNodes returns the built-in multi-region relay nodes (cn / hk / global).
func DefaultRelayNodes() []RelayNode {
	return []RelayNode{
		{
			ID:     "cn",
			Region: "cn",
			Label:  "中国",
			URL:    "https://botvis.youidian.com",
			Status: NodeStatusUnknown,
		},
		{
			ID:     "hk",
			Region: "hk",
			Label:  "香港",
			URL:    "https://hk-relay.botvis.dev",
			Status: NodeStatusUnknown,
		},
		{
			ID:     "global",
			Region: "global",
			Label:  "海外",
			URL:    "https://global-relay.botvis.dev",
			Status: NodeStatusUnknown,
		},
	}
}

// ParseRelayNodesEnv parses BOTVIS_RELAY_NODES from either JSON array or "cn=url,hk=url,global=url" syntax.
// Falls back to DefaultRelayNodes when raw is empty or contains no valid nodes.
func ParseRelayNodesEnv(raw string) []RelayNode {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return DefaultRelayNodes()
	}

	if strings.HasPrefix(trimmed, "[") {
		var parsed []RelayNode
		if err := json.Unmarshal([]byte(trimmed), &parsed); err == nil {
			cleaned := sanitizeNodes(parsed)
			if len(cleaned) > 0 {
				return cleaned
			}
		}
		return DefaultRelayNodes()
	}

	parts := strings.Split(trimmed, ",")
	nodes := make([]RelayNode, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		eq := strings.IndexByte(part, '=')
		if eq <= 0 || eq >= len(part)-1 {
			continue
		}
		region := strings.ToLower(strings.TrimSpace(part[:eq]))
		nodeURL := strings.TrimRight(strings.TrimSpace(part[eq+1:]), "/")
		if !isValidRelayHTTPURL(nodeURL) {
			continue
		}
		nodes = append(nodes, RelayNode{
			ID:     region,
			Region: region,
			Label:  defaultRegionLabel(region),
			URL:    nodeURL,
			Status: NodeStatusUnknown,
		})
	}
	if len(nodes) == 0 {
		return DefaultRelayNodes()
	}
	return nodes
}

func sanitizeNodes(in []RelayNode) []RelayNode {
	out := make([]RelayNode, 0, len(in))
	seen := make(map[string]struct{}, len(in))
	for _, n := range in {
		nodeURL := strings.TrimRight(strings.TrimSpace(n.URL), "/")
		if !isValidRelayHTTPURL(nodeURL) {
			continue
		}
		region := strings.ToLower(strings.TrimSpace(n.Region))
		id := strings.TrimSpace(n.ID)
		if region == "" {
			region = strings.ToLower(id)
		}
		if region == "" {
			region = "global"
		}
		if id == "" {
			id = region
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		label := strings.TrimSpace(n.Label)
		if label == "" {
			label = defaultRegionLabel(region)
		}
		status := strings.TrimSpace(n.Status)
		if status == "" {
			status = NodeStatusUnknown
		}
		out = append(out, RelayNode{
			ID:        id,
			Region:    region,
			Label:     label,
			URL:       nodeURL,
			LatencyMs: copyInt64Ptr(n.LatencyMs),
			Status:    status,
		})
	}
	return out
}

func defaultRegionLabel(region string) string {
	switch strings.ToLower(strings.TrimSpace(region)) {
	case "cn":
		return "中国"
	case "hk":
		return "香港"
	case "global":
		return "海外"
	case "custom":
		return "自定义"
	default:
		if region == "" {
			return "海外"
		}
		return region
	}
}

func isValidRelayHTTPURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return false
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https", "ws", "wss":
		return true
	default:
		return false
	}
}

func pingURLForNode(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return ""
	}
	switch strings.ToLower(u.Scheme) {
	case "wss":
		u.Scheme = "https"
	case "ws":
		u.Scheme = "http"
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/v1/ping"
	u.RawQuery = ""
	u.Fragment = ""
	return u.String()
}

// ProbeNodes concurrently pings /v1/ping on all given nodes and returns updated copies with latencyMs and status.
func ProbeNodes(ctx context.Context, client *http.Client, nodes []RelayNode) []RelayNode {
	if client == nil {
		client = &http.Client{Timeout: defaultProbeTimeout}
	}
	results := make([]RelayNode, len(nodes))
	var wg sync.WaitGroup
	for i, node := range nodes {
		wg.Add(1)
		go func(idx int, n RelayNode) {
			defer wg.Done()
			results[idx] = probeSingleNode(ctx, client, n)
		}(i, node)
	}
	wg.Wait()
	return results
}

func probeSingleNode(ctx context.Context, client *http.Client, node RelayNode) RelayNode {
	out := node
	out.LatencyMs = nil
	out.Status = NodeStatusOffline

	pingURL := pingURLForNode(node.URL)
	if pingURL == "" {
		return out
	}

	probeCtx, cancel := context.WithTimeout(ctx, defaultProbeTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, pingURL, nil)
	if err != nil {
		return out
	}

	start := time.Now()
	resp, err := client.Do(req)
	elapsed := time.Since(start)
	if err != nil {
		return out
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return out
	}

	var body struct {
		OK     bool   `json:"ok"`
		Region string `json:"region"`
		Label  string `json:"label"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil || !body.OK {
		return out
	}

	ms := elapsed.Milliseconds()
	out.LatencyMs = &ms
	out.Status = NodeStatusOnline
	if out.Label == "" && strings.TrimSpace(body.Label) != "" {
		out.Label = strings.TrimSpace(body.Label)
	}
	return out
}

// SelectFastestNode picks the healthy online node with the lowest measured RTT.
func SelectFastestNode(nodes []RelayNode) *RelayNode {
	var best *RelayNode
	for i := range nodes {
		n := &nodes[i]
		if n.Status != NodeStatusOnline || n.LatencyMs == nil {
			continue
		}
		if best == nil || *n.LatencyMs < *best.LatencyMs {
			best = n
		}
	}
	if best == nil {
		return nil
	}
	cp := copyRelayNode(*best)
	return &cp
}

func copyRelayNode(n RelayNode) RelayNode {
	return RelayNode{
		ID:        n.ID,
		Region:    n.Region,
		Label:     n.Label,
		URL:       n.URL,
		LatencyMs: copyInt64Ptr(n.LatencyMs),
		Status:    n.Status,
	}
}

func copyRelayNodes(in []RelayNode) []RelayNode {
	if len(in) == 0 {
		return []RelayNode{}
	}
	out := make([]RelayNode, len(in))
	for i, n := range in {
		out[i] = copyRelayNode(n)
	}
	return out
}

func copyInt64Ptr(p *int64) *int64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}
