package updater

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultDownloadConcurrency  = 4
	defaultDownloadChunkSize    = 4 * 1024 * 1024 // 4 MiB
	defaultDownloadIdleTimeout  = 60 * time.Second
	defaultHeadProbeTimeout     = 20 * time.Second
	defaultChunkRetryDelay      = 250 * time.Millisecond
	defaultSlowFallbackGrace    = 10 * time.Second
	defaultMinProxyBytesPerSec  = 128 * 1024 // 128 KiB/s
	downloadProgressHeartbeat   = 500 * time.Millisecond
	downloadSpeedWindow         = 3 * time.Second
	maxChunkDownloadAttempts    = 3

	downloadPhaseDownloading    = "downloading"
	downloadPhaseRetrying       = "retrying"
	downloadPhaseFallbackDirect = "fallback_direct"
)

var errRangeNotSupported = errors.New("server does not support HTTP range requests")

type downloadProgressSnapshot struct {
	percent        float64
	downloaded     int64
	total          int64
	bytesPerSecond int64
	phase          string
}

type downloadResumeState struct {
	URL          string `json:"url"`
	TotalBytes   int64  `json:"totalBytes"`
	ChunkSize    int64  `json:"chunkSize"`
	ETag         string `json:"etag,omitempty"`
	LastModified string `json:"lastModified,omitempty"`
	SHA256       string `json:"sha256,omitempty"`
	SingleStream bool   `json:"singleStream,omitempty"`
	Completed    []bool `json:"completed,omitempty"`
}

type headProbeInfo struct {
	acceptRanges bool
	totalBytes   int64
	etag         string
	lastModified string
}

type downloadFailure struct {
	message   string
	canRetry  bool
	cleanPart bool
	proxySlow bool
}

func (e *downloadFailure) Error() string {
	return e.message
}

type speedSample struct {
	at    time.Time
	bytes int64
}

type downloadProgressTracker struct {
	mu              sync.Mutex
	totalBytes      int64
	currentBytes    int64
	phaseStartBytes int64
	lastPercent     float64
	lastNotify      time.Time
	lastWallNotify  time.Time
	phase           string
	samples         []speedSample
	now             func() time.Time
	onProgress      func(downloadProgressSnapshot)
}

func newDownloadProgressTracker(
	totalBytes int64,
	initialBytes int64,
	now func() time.Time,
	onProgress func(downloadProgressSnapshot),
) *downloadProgressTracker {
	if initialBytes < 0 {
		initialBytes = 0
	}
	wallNow := time.Now()
	return &downloadProgressTracker{
		totalBytes:      totalBytes,
		currentBytes:    initialBytes,
		phaseStartBytes: initialBytes,
		lastNotify:      now(),
		lastWallNotify:  wallNow,
		phase:           downloadPhaseDownloading,
		samples:         []speedSample{{at: wallNow, bytes: initialBytes}},
		now:             now,
		onProgress:      onProgress,
	}
}

func (t *downloadProgressTracker) computeSpeedLocked(wallNow time.Time, currentBytes int64) int64 {
	if len(t.samples) == 0 {
		t.samples = append(t.samples, speedSample{at: wallNow, bytes: currentBytes})
		return 0
	}
	last := &t.samples[len(t.samples)-1]
	if wallNow.Sub(last.at) >= 50*time.Millisecond {
		t.samples = append(t.samples, speedSample{at: wallNow, bytes: currentBytes})
	} else {
		last.bytes = currentBytes
	}

	cutoff := wallNow.Add(-downloadSpeedWindow)
	trim := 0
	for trim < len(t.samples)-1 && t.samples[trim+1].at.Before(cutoff) {
		trim++
	}
	if trim > 0 {
		t.samples = append([]speedSample(nil), t.samples[trim:]...)
	}

	if len(t.samples) < 2 {
		return 0
	}
	oldest := t.samples[0]
	dt := wallNow.Sub(oldest.at).Seconds()
	if dt <= 0.05 {
		return 0
	}
	delta := currentBytes - oldest.bytes
	if delta <= 0 {
		return 0
	}
	return int64(float64(delta) / dt)
}

func (t *downloadProgressTracker) setPhase(phase string, currentBytes int64) {
	t.mu.Lock()
	if currentBytes < 0 {
		currentBytes = 0
	}
	if t.totalBytes > 0 && currentBytes > t.totalBytes {
		currentBytes = t.totalBytes
	}
	wallNow := time.Now()
	t.phase = phase
	t.currentBytes = currentBytes
	t.phaseStartBytes = currentBytes
	t.samples = []speedSample{{at: wallNow, bytes: currentBytes}}
	t.lastNotify = t.now()
	t.lastWallNotify = wallNow
	snap := downloadProgressSnapshot{
		percent:        t.lastPercent,
		downloaded:     currentBytes,
		total:          t.totalBytes,
		bytesPerSecond: 0,
		phase:          t.phase,
	}
	onProgress := t.onProgress
	t.mu.Unlock()
	if onProgress != nil {
		onProgress(snap)
	}
}

func (t *downloadProgressTracker) report(currentBytes int64, force bool) {
	t.mu.Lock()
	if currentBytes < 0 {
		currentBytes = 0
	}
	if t.totalBytes > 0 && currentBytes > t.totalBytes {
		currentBytes = t.totalBytes
	}

	if t.phase != downloadPhaseDownloading && currentBytes > t.phaseStartBytes {
		t.phase = downloadPhaseDownloading
	}
	t.currentBytes = currentBytes

	nextPct := t.lastPercent
	if t.totalBytes > 0 && currentBytes > 0 {
		computed := math.Min(99.0, math.Floor((float64(currentBytes)/float64(t.totalBytes))*100.0))
		if computed > nextPct {
			nextPct = computed
		}
	}

	now := t.now()
	wallNow := time.Now()
	shouldNotify := force
	if !shouldNotify && nextPct >= t.lastPercent+downloadProgressMinStep && (now.Sub(t.lastNotify) >= downloadNotifyInterval || nextPct > t.lastPercent) {
		shouldNotify = true
	}
	if !shouldNotify && wallNow.Sub(t.lastWallNotify) >= downloadProgressHeartbeat {
		shouldNotify = true
	}
	if !shouldNotify {
		t.mu.Unlock()
		return
	}
	t.lastPercent = nextPct
	t.lastNotify = now
	t.lastWallNotify = wallNow
	bps := t.computeSpeedLocked(wallNow, currentBytes)
	snap := downloadProgressSnapshot{
		percent:        nextPct,
		downloaded:     currentBytes,
		total:          t.totalBytes,
		bytesPerSecond: bps,
		phase:          t.phase,
	}
	onProgress := t.onProgress
	t.mu.Unlock()
	if onProgress != nil {
		onProgress(snap)
	}
}

func (t *downloadProgressTracker) startHeartbeat(ctx context.Context, getBytes func() int64) func() {
	stopCh := make(chan struct{})
	var stopOnce sync.Once
	go func() {
		ticker := time.NewTicker(1 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-stopCh:
				return
			case <-ticker.C:
				t.report(getBytes(), true)
			}
		}
	}()
	return func() {
		stopOnce.Do(func() { close(stopCh) })
	}
}

func downloadStatePath(partPath string) string {
	return partPath + ".state.json"
}

func removeDownloadPartArtifacts(partPath string) {
	_ = os.Remove(partPath)
	_ = os.Remove(downloadStatePath(partPath))
	_ = os.Remove(downloadStatePath(partPath) + ".tmp")
}

func loadDownloadResumeState(statePath string) (*downloadResumeState, error) {
	raw, err := os.ReadFile(statePath)
	if err != nil {
		return nil, err
	}
	var st downloadResumeState
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

func saveDownloadResumeState(statePath string, st *downloadResumeState) error {
	raw, err := json.Marshal(st)
	if err != nil {
		return err
	}
	tmpPath := statePath + ".tmp"
	if err := os.WriteFile(tmpPath, raw, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, statePath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func (m *Manager) shouldOfferDirectFallback(targetURL string) bool {
	if m.directDownloadClient == nil {
		return false
	}
	if m.explicitDirectClient {
		return true
	}
	if m.proxyResolver == nil {
		return false
	}
	req, err := http.NewRequest(http.MethodGet, targetURL, nil)
	if err != nil {
		return false
	}
	proxyURL, err := m.proxyResolver(req)
	return err == nil && proxyURL != nil
}

func (m *Manager) startSlowProxyMonitor(
	ctx context.Context,
	cancel context.CancelFunc,
	progressBytes func() int64,
	slowTriggered *atomic.Bool,
) func() {
	grace := m.downloadSlowFallbackGrace
	minBps := m.downloadMinProxyBytesPerSec
	if grace <= 0 || minBps <= 0 {
		return func() {}
	}
	stopCh := make(chan struct{})
	var stopOnce sync.Once
	go func() {
		checkInterval := grace / 2
		if checkInterval < 50*time.Millisecond {
			checkInterval = 50 * time.Millisecond
		}
		if checkInterval > 2*time.Second {
			checkInterval = 2 * time.Second
		}
		startedAt := time.Now()
		windowStartAt := startedAt
		windowStartBytes := progressBytes()

		ticker := time.NewTicker(checkInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-stopCh:
				return
			case now := <-ticker.C:
				if now.Sub(startedAt) < grace {
					continue
				}
				windowDur := now.Sub(windowStartAt)
				if windowDur < grace {
					continue
				}
				curBytes := progressBytes()
				deltaBytes := curBytes - windowStartBytes
				if deltaBytes < 0 {
					deltaBytes = 0
				}
				if float64(deltaBytes)/windowDur.Seconds() < float64(minBps) {
					slowTriggered.Store(true)
					cancel()
					return
				}
				windowStartAt = now
				windowStartBytes = curBytes
			}
		}
	}()
	return func() {
		stopOnce.Do(func() { close(stopCh) })
	}
}

func (m *Manager) downloadArtifactToPart(
	ctx context.Context,
	artifact *Artifact,
	partPath string,
	userAgent string,
) *downloadFailure {
	targetURL := strings.TrimSpace(artifact.URL)
	canFallbackDirect := m.shouldOfferDirectFallback(targetURL)

	fail := m.downloadArtifactWithClient(ctx, m.downloadClient, artifact, targetURL, partPath, userAgent, canFallbackDirect)
	if fail == nil || !canFallbackDirect || ctx.Err() != nil || !fail.canRetry {
		return fail
	}

	if fail.cleanPart {
		removeDownloadPartArtifacts(partPath)
	}
	m.publishDownloadPhase(downloadPhaseFallbackDirect)

	directFail := m.downloadArtifactWithClient(ctx, m.directDownloadClient, artifact, targetURL, partPath, userAgent, false)
	if directFail == nil {
		return nil
	}

	// If the proxy was working (only aborted for low throughput) and direct is unreachable
	// (e.g. corporate firewall), resume via proxy without the slow-speed cutoff.
	if fail.proxySlow && ctx.Err() == nil {
		if directFail.cleanPart {
			removeDownloadPartArtifacts(partPath)
		}
		m.publishDownloadPhase(downloadPhaseRetrying)
		return m.downloadArtifactWithClient(ctx, m.downloadClient, artifact, targetURL, partPath, userAgent, false)
	}
	return directFail
}

func (m *Manager) downloadArtifactWithClient(
	ctx context.Context,
	client *http.Client,
	artifact *Artifact,
	targetURL string,
	partPath string,
	userAgent string,
	allowSlowCutoff bool,
) *downloadFailure {
	concurrency := m.downloadConcurrency
	if concurrency <= 0 {
		concurrency = defaultDownloadConcurrency
	}
	chunkSize := m.downloadChunkSize
	if chunkSize <= 0 {
		chunkSize = defaultDownloadChunkSize
	}
	minParallelBytes := chunkSize * 2

	// Skip the extra HEAD round-trip when the manifest already tells us the file is small
	// or concurrency is set to 1.
	shouldProbe := concurrency > 1 && (artifact.Size <= 0 || artifact.Size >= minParallelBytes)
	var probe headProbeInfo
	if shouldProbe {
		var probeNetErr error
		probe, probeNetErr = m.probeArtifactHead(ctx, client, targetURL, userAgent)
		if probeNetErr != nil && allowSlowCutoff {
			return &downloadFailure{
				message:  fmt.Sprintf("Failed to probe update via proxy: %v", probeNetErr),
				canRetry: true,
			}
		}
		if probe.acceptRanges && probe.totalBytes >= minParallelBytes {
			fail := m.downloadArtifactParallel(ctx, client, artifact, targetURL, partPath, userAgent, probe, concurrency, chunkSize, allowSlowCutoff)
			if fail == nil {
				return nil
			}
			// If a proxy or origin advertised Accept-Ranges on HEAD but rejected Range on GET,
			// transparently fall back to single-stream download.
			if fail.message != errRangeNotSupported.Error() {
				return fail
			}
			removeDownloadPartArtifacts(partPath)
		}
	}

	return m.downloadArtifactSingleStream(ctx, client, artifact, targetURL, partPath, userAgent, probe, allowSlowCutoff)
}

func (m *Manager) probeArtifactHead(ctx context.Context, client *http.Client, targetURL string, userAgent string) (headProbeInfo, error) {
	probeCtx, cancel := context.WithTimeout(ctx, defaultHeadProbeTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(probeCtx, http.MethodHead, targetURL, nil)
	if err != nil {
		return headProbeInfo{}, nil
	}
	req.Header.Set("User-Agent", userAgent)

	resp, err := client.Do(req)
	if err != nil {
		return headProbeInfo{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK || resp.ContentLength <= 0 {
		return headProbeInfo{}, nil
	}
	acceptRanges := strings.Contains(strings.ToLower(resp.Header.Get("Accept-Ranges")), "bytes")
	return headProbeInfo{
		acceptRanges: acceptRanges,
		totalBytes:   resp.ContentLength,
		etag:         strings.TrimSpace(resp.Header.Get("ETag")),
		lastModified: strings.TrimSpace(resp.Header.Get("Last-Modified")),
	}, nil
}

func (m *Manager) downloadArtifactParallel(
	ctx context.Context,
	client *http.Client,
	artifact *Artifact,
	targetURL string,
	partPath string,
	userAgent string,
	probe headProbeInfo,
	concurrency int,
	chunkSize int64,
	allowSlowCutoff bool,
) *downloadFailure {
	totalBytes := probe.totalBytes
	numChunks := int((totalBytes + chunkSize - 1) / chunkSize)
	if numChunks <= 1 {
		return &downloadFailure{message: errRangeNotSupported.Error(), canRetry: true}
	}

	statePath := downloadStatePath(partPath)
	expectedSHA := strings.ToLower(strings.TrimSpace(artifact.SHA256))

	var state *downloadResumeState
	if existing, err := loadDownloadResumeState(statePath); err == nil &&
		!existing.SingleStream &&
		existing.URL == targetURL &&
		existing.TotalBytes == totalBytes &&
		existing.ChunkSize == chunkSize &&
		strings.EqualFold(existing.SHA256, expectedSHA) &&
		len(existing.Completed) == numChunks &&
		(probe.etag == "" || existing.ETag == probe.etag) &&
		(probe.lastModified == "" || existing.LastModified == probe.lastModified) {
		if info, statErr := os.Stat(partPath); statErr == nil && !info.IsDir() && info.Size() == totalBytes {
			state = existing
		}
	}

	var partFile *os.File
	var err error
	if state != nil {
		partFile, err = os.OpenFile(partPath, os.O_RDWR, 0o600)
		if err != nil {
			state = nil
		}
	}
	if state == nil {
		removeDownloadPartArtifacts(partPath)
		partFile, err = os.OpenFile(partPath, os.O_CREATE|os.O_RDWR|os.O_TRUNC, 0o600)
		if err != nil {
			return &downloadFailure{
				message:   fmt.Sprintf("Failed to open temporary update file: %v", err),
				canRetry:  true,
				cleanPart: true,
			}
		}
		if err := partFile.Truncate(totalBytes); err != nil {
			_ = partFile.Close()
			return &downloadFailure{
				message:   fmt.Sprintf("Failed to allocate temporary update file: %v", err),
				canRetry:  true,
				cleanPart: true,
			}
		}
		state = &downloadResumeState{
			URL:          targetURL,
			TotalBytes:   totalBytes,
			ChunkSize:    chunkSize,
			ETag:         probe.etag,
			LastModified: probe.lastModified,
			SHA256:       expectedSHA,
			Completed:    make([]bool, numChunks),
		}
		_ = saveDownloadResumeState(statePath, state)
	}

	var pendingChunks []int
	var alreadyBytes int64
	for i := 0; i < numChunks; i++ {
		start := int64(i) * chunkSize
		end := minInt64(start+chunkSize-1, totalBytes-1)
		cLen := end - start + 1
		if state.Completed[i] {
			alreadyBytes += cLen
		} else {
			pendingChunks = append(pendingChunks, i)
		}
	}

	tracker := newDownloadProgressTracker(totalBytes, alreadyBytes, m.now, m.updateDownloadProgress)
	var downloadedBytes atomic.Int64
	downloadedBytes.Store(alreadyBytes)
	if alreadyBytes > 0 {
		tracker.report(alreadyBytes, true)
	}

	if len(pendingChunks) > 0 {
		groupCtx, cancelGroup := context.WithCancel(ctx)
		defer cancelGroup()

		stopHeartbeat := tracker.startHeartbeat(groupCtx, downloadedBytes.Load)
		defer stopHeartbeat()

		var slowTriggered atomic.Bool
		if allowSlowCutoff {
			stopMonitor := m.startSlowProxyMonitor(
				groupCtx,
				cancelGroup,
				func() int64 {
					netBytes := downloadedBytes.Load() - alreadyBytes
					if netBytes < 0 {
						return 0
					}
					return netBytes
				},
				&slowTriggered,
			)
			defer stopMonitor()
		}

		jobs := make(chan int, len(pendingChunks))
		for _, idx := range pendingChunks {
			jobs <- idx
		}
		close(jobs)

		workers := concurrency
		if workers > len(pendingChunks) {
			workers = len(pendingChunks)
		}

		var stateMu sync.Mutex
		var failMu sync.Mutex
		var firstFail *downloadFailure
		recordFailure := func(f *downloadFailure) {
			failMu.Lock()
			if firstFail == nil {
				firstFail = f
				cancelGroup()
			}
			failMu.Unlock()
		}

		var wg sync.WaitGroup
		wg.Add(workers)
		for w := 0; w < workers; w++ {
			go func() {
				defer wg.Done()
				for idx := range jobs {
					if groupCtx.Err() != nil {
						return
					}
					start := int64(idx) * chunkSize
					end := minInt64(start+chunkSize-1, totalBytes-1)
					if f := m.downloadChunkWithRetry(
						groupCtx,
						client,
						targetURL,
						userAgent,
						partFile,
						start,
						end,
						&downloadedBytes,
						tracker,
					); f != nil {
						recordFailure(f)
						return
					}
					stateMu.Lock()
					state.Completed[idx] = true
					_ = saveDownloadResumeState(statePath, state)
					stateMu.Unlock()
				}
			}()
		}
		wg.Wait()

		if slowTriggered.Load() {
			_ = partFile.Sync()
			_ = partFile.Close()
			stateMu.Lock()
			_ = saveDownloadResumeState(statePath, state)
			stateMu.Unlock()
			return &downloadFailure{
				message:   "Proxied update download throughput dropped below minimum threshold.",
				canRetry:  true,
				proxySlow: true,
			}
		}

		if firstFail != nil {
			_ = partFile.Sync()
			_ = partFile.Close()
			stateMu.Lock()
			_ = saveDownloadResumeState(statePath, state)
			stateMu.Unlock()
			return firstFail
		}
	}

	if err := partFile.Sync(); err != nil {
		_ = partFile.Close()
		return &downloadFailure{
			message:  fmt.Sprintf("Failed to flush downloaded update: %v", err),
			canRetry: true,
		}
	}
	if err := partFile.Close(); err != nil {
		return &downloadFailure{
			message:  fmt.Sprintf("Failed to close downloaded update: %v", err),
			canRetry: true,
		}
	}
	return nil
}

func (m *Manager) downloadChunkWithRetry(
	ctx context.Context,
	client *http.Client,
	targetURL string,
	userAgent string,
	partFile *os.File,
	start int64,
	end int64,
	downloadedBytes *atomic.Int64,
	tracker *downloadProgressTracker,
) *downloadFailure {
	expectedLen := end - start + 1
	retryDelay := m.chunkRetryDelay
	if retryDelay < 0 {
		retryDelay = 0
	}

	var lastFail *downloadFailure
	for attempt := 0; attempt < maxChunkDownloadAttempts; attempt++ {
		if ctx.Err() != nil {
			return &downloadFailure{
				message:  fmt.Sprintf("Update download interrupted: %v", ctx.Err()),
				canRetry: true,
			}
		}
		if attempt > 0 && retryDelay > 0 {
			timer := time.NewTimer(retryDelay * time.Duration(attempt))
			select {
			case <-ctx.Done():
				timer.Stop()
				return &downloadFailure{
					message:  fmt.Sprintf("Update download interrupted: %v", ctx.Err()),
					canRetry: true,
				}
			case <-timer.C:
			}
		}

		written, f := m.downloadSingleChunk(ctx, client, targetURL, userAgent, partFile, start, end, expectedLen, downloadedBytes, tracker)
		if f == nil {
			return nil
		}
		if written > 0 {
			downloadedBytes.Add(-written)
		}
		lastFail = f
		if !f.canRetry || f.message == errRangeNotSupported.Error() || f.cleanPart {
			return f
		}
		if attempt+1 < maxChunkDownloadAttempts && ctx.Err() == nil {
			tracker.setPhase(downloadPhaseRetrying, downloadedBytes.Load())
		}
	}
	return lastFail
}

func (m *Manager) downloadSingleChunk(
	ctx context.Context,
	client *http.Client,
	targetURL string,
	userAgent string,
	partFile *os.File,
	start int64,
	end int64,
	expectedLen int64,
	downloadedBytes *atomic.Int64,
	tracker *downloadProgressTracker,
) (int64, *downloadFailure) {
	reqCtx, cancelReq := context.WithCancel(ctx)
	defer cancelReq()

	idleTimeout := m.downloadIdleTimeout
	var timedOut atomic.Bool
	var idleTimer *time.Timer
	if idleTimeout > 0 {
		idleTimer = time.AfterFunc(idleTimeout, func() {
			timedOut.Store(true)
			cancelReq()
		})
		defer idleTimer.Stop()
	}

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return 0, &downloadFailure{
			message:   fmt.Sprintf("Invalid download URL: %v", err),
			canRetry:  false,
			cleanPart: true,
		}
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", start, end))

	resp, err := client.Do(req)
	if err != nil {
		if timedOut.Load() {
			return 0, &downloadFailure{
				message:  fmt.Sprintf("Update download stalled for %s without receiving data.", idleTimeout),
				canRetry: true,
			}
		}
		return 0, &downloadFailure{
			message:  fmt.Sprintf("Failed to download update: %v", err),
			canRetry: true,
		}
	}
	defer resp.Body.Close()

	if idleTimer != nil {
		idleTimer.Reset(idleTimeout)
	}

	if resp.StatusCode == http.StatusOK {
		return 0, &downloadFailure{message: errRangeNotSupported.Error(), canRetry: true}
	}
	if resp.StatusCode != http.StatusPartialContent {
		retriable := isRetriableHTTPStatus(resp.StatusCode)
		return 0, &downloadFailure{
			message:   fmt.Sprintf("Update download failed with HTTP %d.", resp.StatusCode),
			canRetry:  true,
			cleanPart: !retriable,
		}
	}
	if cr := strings.TrimSpace(resp.Header.Get("Content-Range")); cr != "" {
		crStart, crEnd, _, ok := parseContentRange(cr)
		if !ok || crStart != start || crEnd != end {
			return 0, &downloadFailure{message: errRangeNotSupported.Error(), canRetry: true}
		}
	}

	buf := make([]byte, 32*1024)
	var chunkWritten int64
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if idleTimer != nil {
				idleTimer.Reset(idleTimeout)
			}
			remaining := expectedLen - chunkWritten
			if int64(n) > remaining {
				return chunkWritten, &downloadFailure{
					message:  "Update download chunk exceeded expected range length.",
					canRetry: true,
				}
			}
			if _, wErr := partFile.WriteAt(buf[:n], start+chunkWritten); wErr != nil {
				return chunkWritten, &downloadFailure{
					message:  fmt.Sprintf("Failed to write update file: %v", wErr),
					canRetry: true,
				}
			}
			chunkWritten += int64(n)
			totalNow := downloadedBytes.Add(int64(n))
			tracker.report(totalNow, false)
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			if timedOut.Load() {
				return chunkWritten, &downloadFailure{
					message:  fmt.Sprintf("Update download stalled for %s without receiving data.", idleTimeout),
					canRetry: true,
				}
			}
			return chunkWritten, &downloadFailure{
				message:  fmt.Sprintf("Update download interrupted: %v", readErr),
				canRetry: true,
			}
		}
	}

	if chunkWritten != expectedLen {
		return chunkWritten, &downloadFailure{
			message:  fmt.Sprintf("Update download interrupted: short chunk read (%d of %d bytes).", chunkWritten, expectedLen),
			canRetry: true,
		}
	}
	return chunkWritten, nil
}

func (m *Manager) downloadArtifactSingleStream(
	ctx context.Context,
	client *http.Client,
	artifact *Artifact,
	targetURL string,
	partPath string,
	userAgent string,
	probe headProbeInfo,
	allowSlowCutoff bool,
) *downloadFailure {
	statePath := downloadStatePath(partPath)
	expectedSHA := strings.ToLower(strings.TrimSpace(artifact.SHA256))

	var resumeOffset int64
	if existing, err := loadDownloadResumeState(statePath); err == nil &&
		existing.SingleStream &&
		existing.URL == targetURL &&
		strings.EqualFold(existing.SHA256, expectedSHA) &&
		(probe.etag == "" || existing.ETag == probe.etag) &&
		(probe.lastModified == "" || existing.LastModified == probe.lastModified) {
		if info, statErr := os.Stat(partPath); statErr == nil && !info.IsDir() && info.Size() > 0 {
			if artifact.Size <= 0 || info.Size() < artifact.Size {
				resumeOffset = info.Size()
			}
		}
	}

	reqCtx, cancelReq := context.WithCancel(ctx)
	defer cancelReq()

	var writtenAtomic atomic.Int64
	writtenAtomic.Store(resumeOffset)
	var baseOffsetAtomic atomic.Int64
	baseOffsetAtomic.Store(resumeOffset)

	var slowTriggered atomic.Bool
	if allowSlowCutoff {
		stopMonitor := m.startSlowProxyMonitor(
			reqCtx,
			cancelReq,
			func() int64 {
				netBytes := writtenAtomic.Load() - baseOffsetAtomic.Load()
				if netBytes < 0 {
					return 0
				}
				return netBytes
			},
			&slowTriggered,
		)
		defer stopMonitor()
	}

	idleTimeout := m.downloadIdleTimeout
	var timedOut atomic.Bool
	var idleTimer *time.Timer
	if idleTimeout > 0 {
		idleTimer = time.AfterFunc(idleTimeout, func() {
			timedOut.Store(true)
			cancelReq()
		})
		defer idleTimer.Stop()
	}

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return &downloadFailure{
			message:   fmt.Sprintf("Invalid download URL: %v", err),
			canRetry:  false,
			cleanPart: true,
		}
	}
	req.Header.Set("User-Agent", userAgent)
	if resumeOffset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", resumeOffset))
	}

	resp, err := client.Do(req)
	if err != nil {
		if slowTriggered.Load() {
			return &downloadFailure{
				message:   "Proxied update download throughput dropped below minimum threshold.",
				canRetry:  true,
				proxySlow: true,
			}
		}
		if timedOut.Load() {
			return &downloadFailure{
				message:  fmt.Sprintf("Update download stalled for %s without receiving data.", idleTimeout),
				canRetry: true,
			}
		}
		return &downloadFailure{
			message:  fmt.Sprintf("Failed to download update: %v", err),
			canRetry: true,
		}
	}
	defer resp.Body.Close()

	if idleTimer != nil {
		idleTimer.Reset(idleTimeout)
	}

	// If Range resume was rejected with 416, clean stale state and retry once from byte 0.
	if resp.StatusCode == http.StatusRequestedRangeNotSatisfiable && resumeOffset > 0 {
		_ = resp.Body.Close()
		removeDownloadPartArtifacts(partPath)
		return m.downloadArtifactSingleStream(ctx, client, artifact, targetURL, partPath, userAgent, probe, allowSlowCutoff)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		retriable := isRetriableHTTPStatus(resp.StatusCode)
		return &downloadFailure{
			message:   fmt.Sprintf("Update download failed with HTTP %d.", resp.StatusCode),
			canRetry:  true,
			cleanPart: !retriable,
		}
	}

	resuming := false
	var totalBytes int64
	if resumeOffset > 0 && resp.StatusCode == http.StatusPartialContent {
		if crStart, _, crTotal, ok := parseContentRange(resp.Header.Get("Content-Range")); ok && crStart == resumeOffset {
			resuming = true
			if crTotal > 0 {
				totalBytes = crTotal
			} else if resp.ContentLength > 0 {
				totalBytes = resumeOffset + resp.ContentLength
			}
		}
	}
	if !resuming {
		resumeOffset = 0
		baseOffsetAtomic.Store(0)
		writtenAtomic.Store(0)
		if resp.ContentLength > 0 {
			totalBytes = resp.ContentLength
		}
	}
	if totalBytes <= 0 && artifact.Size > 0 {
		totalBytes = artifact.Size
	}

	openFlags := os.O_CREATE | os.O_WRONLY | os.O_TRUNC
	if resuming {
		openFlags = os.O_WRONLY | os.O_APPEND
	} else {
		_ = os.Remove(statePath)
	}
	partFile, err := os.OpenFile(partPath, openFlags, 0o600)
	if err != nil {
		return &downloadFailure{
			message:   fmt.Sprintf("Failed to open temporary update file: %v", err),
			canRetry:  true,
			cleanPart: !resuming,
		}
	}

	singleState := &downloadResumeState{
		URL:          targetURL,
		TotalBytes:   totalBytes,
		ETag:         firstNonEmpty(strings.TrimSpace(resp.Header.Get("ETag")), probe.etag),
		LastModified: firstNonEmpty(strings.TrimSpace(resp.Header.Get("Last-Modified")), probe.lastModified),
		SHA256:       expectedSHA,
		SingleStream: true,
	}
	_ = saveDownloadResumeState(statePath, singleState)

	tracker := newDownloadProgressTracker(totalBytes, resumeOffset, m.now, m.updateDownloadProgress)
	written := resumeOffset
	if written > 0 {
		tracker.report(written, true)
	}
	stopHeartbeat := tracker.startHeartbeat(reqCtx, writtenAtomic.Load)
	defer stopHeartbeat()

	buf := make([]byte, 32*1024)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if idleTimer != nil {
				idleTimer.Reset(idleTimeout)
			}
			if _, wErr := partFile.Write(buf[:n]); wErr != nil {
				_ = partFile.Close()
				return &downloadFailure{
					message:  fmt.Sprintf("Failed to write update file: %v", wErr),
					canRetry: true,
				}
			}
			written += int64(n)
			writtenAtomic.Store(written)
			tracker.report(written, false)
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			_ = partFile.Sync()
			_ = partFile.Close()
			if slowTriggered.Load() {
				return &downloadFailure{
					message:   "Proxied update download throughput dropped below minimum threshold.",
					canRetry:  true,
					proxySlow: true,
				}
			}
			if timedOut.Load() {
				return &downloadFailure{
					message:  fmt.Sprintf("Update download stalled for %s without receiving data.", idleTimeout),
					canRetry: true,
				}
			}
			return &downloadFailure{
				message:  fmt.Sprintf("Update download interrupted: %v", readErr),
				canRetry: true,
			}
		}
	}

	if err := partFile.Sync(); err != nil {
		_ = partFile.Close()
		return &downloadFailure{
			message:  fmt.Sprintf("Failed to flush downloaded update: %v", err),
			canRetry: true,
		}
	}
	if err := partFile.Close(); err != nil {
		return &downloadFailure{
			message:  fmt.Sprintf("Failed to close downloaded update: %v", err),
			canRetry: true,
		}
	}
	return nil
}

func parseContentRange(header string) (start int64, end int64, total int64, ok bool) {
	trimmed := strings.TrimSpace(header)
	if !strings.HasPrefix(strings.ToLower(trimmed), "bytes ") {
		return 0, 0, 0, false
	}
	spec := strings.TrimSpace(trimmed[len("bytes "):])
	rangePart, totalPart, hasSlash := strings.Cut(spec, "/")
	if !hasSlash {
		return 0, 0, 0, false
	}
	startStr, endStr, hasDash := strings.Cut(strings.TrimSpace(rangePart), "-")
	if !hasDash {
		return 0, 0, 0, false
	}
	s, err1 := strconv.ParseInt(strings.TrimSpace(startStr), 10, 64)
	e, err2 := strconv.ParseInt(strings.TrimSpace(endStr), 10, 64)
	if err1 != nil || err2 != nil || s < 0 || e < s {
		return 0, 0, 0, false
	}
	totalPart = strings.TrimSpace(totalPart)
	if totalPart == "*" {
		return s, e, -1, true
	}
	t, err3 := strconv.ParseInt(totalPart, 10, 64)
	if err3 != nil || t <= e {
		return 0, 0, 0, false
	}
	return s, e, t, true
}

func isRetriableHTTPStatus(code int) bool {
	return code == http.StatusRequestTimeout || code == http.StatusTooManyRequests || code >= 500
}

func minInt64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}
