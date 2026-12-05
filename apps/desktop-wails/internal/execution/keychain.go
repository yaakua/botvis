package execution

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

var validCredentialRefPrefixes = []string{
	"keychain://",
	"keychain:",
	"env://",
	"env:",
	"vault://",
	"vault:",
	"op://",
	"provider-session://",
	"ref://",
}

type secretRegexRule struct {
	name        string
	re          *regexp.Regexp
	replacement string
	isAssign    bool
}

var secretRegexRules = []secretRegexRule{
	{
		name:        "pattern:private_key_block",
		re:          regexp.MustCompile(`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----`),
		replacement: "[REDACTED:PRIVATE_KEY]",
	},
	{
		name:        "pattern:anthropic_key",
		re:          regexp.MustCompile(`\bsk-ant-[A-Za-z0-9_-]{12,}\b`),
		replacement: "[REDACTED:API_KEY]",
	},
	{
		name:        "pattern:openai_key",
		re:          regexp.MustCompile(`\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{16,}\b`),
		replacement: "[REDACTED:API_KEY]",
	},
	{
		name:        "pattern:github_token",
		re:          regexp.MustCompile(`\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b`),
		replacement: "[REDACTED:GITHUB_TOKEN]",
	},
	{
		name:        "pattern:github_pat",
		re:          regexp.MustCompile(`\bgithub_pat_[A-Za-z0-9_]{20,}\b`),
		replacement: "[REDACTED:GITHUB_TOKEN]",
	},
	{
		name:        "pattern:slack_token",
		re:          regexp.MustCompile(`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`),
		replacement: "[REDACTED:SLACK_TOKEN]",
	},
	{
		name:        "pattern:aws_access_key",
		re:          regexp.MustCompile(`\bAKIA[0-9A-Z]{16}\b`),
		replacement: "[REDACTED:AWS_KEY]",
	},
	{
		name:        "pattern:google_api_key",
		re:          regexp.MustCompile(`\bAIza[0-9A-Za-z_-]{30,}\b`),
		replacement: "[REDACTED:API_KEY]",
	},
	{
		name:        "pattern:bearer_token",
		re:          regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{8,}`),
		replacement: "Bearer [REDACTED:TOKEN]",
	},
	{
		name:        "pattern:basic_auth",
		re:          regexp.MustCompile(`(?i)\bBasic\s+[A-Za-z0-9+/=]{12,}`),
		replacement: "Basic [REDACTED:TOKEN]",
	},
	{
		name:     "pattern:credential_assignment",
		re:       regexp.MustCompile(`(?i)\b(api[_-]?key|api[_-]?secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|private[_-]?key|password|passwd|pwd|token)\b(\s*[:=]\s*["']?)([^\s"',;}{]{4,})(["']?)`),
		isAssign: true,
	},
}

var sensitiveFieldRe = regexp.MustCompile(
	`(?i)^(?:api[_-]?key|api[_-]?secret|secret|secret[_-]?key|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|password|passwd|pwd|private[_-]?key|authorization|cookie|set[_-]?cookie|credential|raw[_-]?secret|plaintext[_-]?secret)$`,
)

var safeFieldNames = map[string]bool{
	"credentialref":   true,
	"credential_ref":  true,
	"excludedsecrets": true,
	"excluded_secrets": true,
	"tokenbudget":     true,
	"inputtokens":     true,
	"outputtokens":    true,
	"totaltokens":     true,
	"tokens":          true,
}

// KeychainValidator enforces credential reference rules and rejects plaintext secrets.
type KeychainValidator struct{}

// NewKeychainValidator constructs a KeychainValidator.
func NewKeychainValidator() *KeychainValidator {
	return &KeychainValidator{}
}

// ValidateCredentialRef verifies that credentialRef is a non-empty safe reference
// (e.g. keychain://, env://, env:, vault://, op://) and contains no plaintext secret.
func (v *KeychainValidator) ValidateCredentialRef(credentialRef string) error {
	trimmed := strings.TrimSpace(credentialRef)
	if trimmed == "" {
		return &domain.PlaintextSecretError{
			Message: "credentialRef is required and must be a non-empty reference string",
		}
	}
	if ContainsPlaintextSecret(trimmed) {
		return &domain.PlaintextSecretError{
			Message: "Plaintext credentials are prohibited in credentialRef; store the secret in Keychain and pass a keychain://botvis/... or env:// reference",
		}
	}
	if !IsValidCredentialRef(trimmed) {
		return &domain.PlaintextSecretError{
			Message: fmt.Sprintf("Invalid credentialRef %q. Expected a reference prefix such as keychain://, env://, vault://, or op://", credentialRef),
		}
	}
	return nil
}

// IsValidCredentialRef reports whether credentialRef is a syntactically valid safe reference.
func IsValidCredentialRef(credentialRef string) bool {
	trimmed := strings.TrimSpace(credentialRef)
	if trimmed == "" || len(trimmed) > 256 {
		return false
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return false
	}
	if ContainsPlaintextSecret(trimmed) {
		return false
	}
	for _, prefix := range validCredentialRefPrefixes {
		if strings.HasPrefix(trimmed, prefix) && len(trimmed) > len(prefix) {
			return true
		}
	}
	return false
}

// ContainsPlaintextSecret reports whether value matches any raw secret or credential pattern.
func ContainsPlaintextSecret(value string) bool {
	if value == "" {
		return false
	}
	for _, rule := range secretRegexRules {
		if rule.isAssign {
			matches := rule.re.FindAllStringSubmatch(value, -1)
			for _, m := range matches {
				if len(m) >= 4 {
					val := strings.TrimSpace(m[3])
					if !strings.HasPrefix(val, "[REDACTED") && !IsValidCredentialRef(val) {
						return true
					}
				}
			}
			continue
		}
		if rule.re.MatchString(value) {
			return true
		}
	}
	return false
}

// ParsedCredentialRef holds the parsed scheme, service, and account of a credentialRef.
type ParsedCredentialRef struct {
	Scheme  string
	Service string
	Account string
	Raw     string
}

// ParseCredentialRef validates and parses credentialRef into its components.
func ParseCredentialRef(credentialRef string, defaultService ...string) (ParsedCredentialRef, error) {
	defSvc := "botvis"
	if len(defaultService) > 0 && defaultService[0] != "" {
		defSvc = defaultService[0]
	}
	if err := (&KeychainValidator{}).ValidateCredentialRef(credentialRef); err != nil {
		return ParsedCredentialRef{}, err
	}
	trimmed := strings.TrimSpace(credentialRef)

	switch {
	case strings.HasPrefix(trimmed, "keychain://"):
		rest := strings.TrimPrefix(trimmed, "keychain://")
		if idx := strings.IndexByte(rest, '/'); idx > 0 {
			svc := rest[:idx]
			acct := rest[idx+1:]
			if acct != "" {
				return ParsedCredentialRef{Scheme: "keychain", Service: svc, Account: acct, Raw: trimmed}, nil
			}
		}
		return ParsedCredentialRef{Scheme: "keychain", Service: defSvc, Account: rest, Raw: trimmed}, nil
	case strings.HasPrefix(trimmed, "keychain:"):
		rest := strings.TrimPrefix(trimmed, "keychain:")
		parts := strings.SplitN(rest, ":", 2)
		if len(parts) == 2 && parts[0] != "" && parts[1] != "" {
			return ParsedCredentialRef{Scheme: "keychain", Service: parts[0], Account: parts[1], Raw: trimmed}, nil
		}
		return ParsedCredentialRef{Scheme: "keychain", Service: defSvc, Account: rest, Raw: trimmed}, nil
	case strings.HasPrefix(trimmed, "env://"):
		return ParsedCredentialRef{Scheme: "env", Service: "env", Account: strings.TrimPrefix(trimmed, "env://"), Raw: trimmed}, nil
	case strings.HasPrefix(trimmed, "env:"):
		return ParsedCredentialRef{Scheme: "env", Service: "env", Account: strings.TrimPrefix(trimmed, "env:"), Raw: trimmed}, nil
	case strings.HasPrefix(trimmed, "vault://"):
		return ParsedCredentialRef{Scheme: "vault", Service: "vault", Account: strings.TrimPrefix(trimmed, "vault://"), Raw: trimmed}, nil
	case strings.HasPrefix(trimmed, "vault:"):
		return ParsedCredentialRef{Scheme: "vault", Service: "vault", Account: strings.TrimPrefix(trimmed, "vault:"), Raw: trimmed}, nil
	case strings.HasPrefix(trimmed, "op://"):
		return ParsedCredentialRef{Scheme: "op", Service: "op", Account: strings.TrimPrefix(trimmed, "op://"), Raw: trimmed}, nil
	case strings.HasPrefix(trimmed, "provider-session://"):
		return ParsedCredentialRef{Scheme: "provider-session", Service: "provider-session", Account: strings.TrimPrefix(trimmed, "provider-session://"), Raw: trimmed}, nil
	default:
		return ParsedCredentialRef{Scheme: "ref", Service: defSvc, Account: strings.TrimPrefix(trimmed, "ref://"), Raw: trimmed}, nil
	}
}

// SecretRedactor sanitizes plaintext secrets and sensitive fields from strings, maps, and HandoffContexts.
type SecretRedactor struct{}

// NewSecretRedactor constructs a SecretRedactor.
func NewSecretRedactor() *SecretRedactor {
	return &SecretRedactor{}
}

// RedactString redacts known secrets and regex-matched credential patterns from input.
func (r *SecretRedactor) RedactString(input string, knownSecrets ...string) (string, []string) {
	if input == "" {
		return input, nil
	}
	output := input
	excluded := map[string]struct{}{}

	for _, secret := range knownSecrets {
		if len(secret) < 4 {
			continue
		}
		if strings.Contains(output, secret) {
			output = strings.ReplaceAll(output, secret, "[REDACTED:SECRET]")
			excluded["known_secret"] = struct{}{}
		}
	}

	for _, rule := range secretRegexRules {
		if rule.isAssign {
			locs := rule.re.FindAllStringSubmatchIndex(output, -1)
			if len(locs) == 0 {
				continue
			}
			var b strings.Builder
			last := 0
			for _, loc := range locs {
				b.WriteString(output[last:loc[0]])
				key := output[loc[2]:loc[3]]
				sep := output[loc[4]:loc[5]]
				val := output[loc[6]:loc[7]]
				quote := output[loc[8]:loc[9]]
				trimmedVal := strings.TrimSpace(val)
				if strings.HasPrefix(trimmedVal, "[REDACTED") || IsValidCredentialRef(trimmedVal) {
					b.WriteString(output[loc[0]:loc[1]])
				} else {
					excluded["field:"+strings.ToLower(key)] = struct{}{}
					b.WriteString(key)
					b.WriteString(sep)
					b.WriteString("[REDACTED]")
					b.WriteString(quote)
				}
				last = loc[1]
			}
			b.WriteString(output[last:])
			output = b.String()
			continue
		}

		if rule.re.MatchString(output) {
			excluded[rule.name] = struct{}{}
			output = rule.re.ReplaceAllString(output, rule.replacement)
		}
	}

	return output, sortedKeys(excluded)
}

// RedactMap deep-redacts a map[string]any, returning a redacted clone and sorted redacted labels.
func (r *SecretRedactor) RedactMap(m map[string]any, knownSecrets ...string) (map[string]any, []string) {
	if m == nil {
		return map[string]any{}, nil
	}
	excluded := map[string]struct{}{}
	redacted := r.walkValue(m, nil, excluded, knownSecrets)
	out, ok := redacted.(map[string]any)
	if !ok {
		return map[string]any{}, sortedKeys(excluded)
	}
	return out, sortedKeys(excluded)
}

// RedactAny deep-redacts strings, slices, and maps recursively.
func (r *SecretRedactor) RedactAny(v any, knownSecrets ...string) (any, []string) {
	excluded := map[string]struct{}{}
	out := r.walkValue(v, nil, excluded, knownSecrets)
	return out, sortedKeys(excluded)
}

func (r *SecretRedactor) walkValue(v any, keyPath []string, excluded map[string]struct{}, knownSecrets []string) any {
	if v == nil {
		return nil
	}
	switch val := v.(type) {
	case string:
		red, labels := r.RedactString(val, knownSecrets...)
		for _, l := range labels {
			excluded[l] = struct{}{}
		}
		return red
	case []string:
		out := make([]string, len(val))
		for i, item := range val {
			red, labels := r.RedactString(item, knownSecrets...)
			for _, l := range labels {
				excluded[l] = struct{}{}
			}
			out[i] = red
		}
		return out
	case []any:
		out := make([]any, len(val))
		for i, item := range val {
			nextPath := append(append([]string(nil), keyPath...), fmt.Sprintf("%d", i))
			out[i] = r.walkValue(item, nextPath, excluded, knownSecrets)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, fv := range val {
			lower := strings.ToLower(k)
			if !safeFieldNames[lower] && sensitiveFieldRe.MatchString(k) && !isZeroValue(fv) {
				if strVal, ok := fv.(string); ok && IsValidCredentialRef(strVal) {
					out[k] = strVal
					continue
				}
				label := "field:" + k
				if len(keyPath) > 0 {
					label = "field:" + strings.Join(append(append([]string(nil), keyPath...), k), ".")
				}
				excluded[label] = struct{}{}
				out[k] = "[REDACTED]"
				continue
			}
			if lower == "excludedsecrets" {
				out[k] = fv
				continue
			}
			nextPath := append(append([]string(nil), keyPath...), k)
			out[k] = r.walkValue(fv, nextPath, excluded, knownSecrets)
		}
		return out
	default:
		rv := reflect.ValueOf(v)
		if rv.Kind() == reflect.Slice {
			out := make([]any, rv.Len())
			for i := 0; i < rv.Len(); i++ {
				nextPath := append(append([]string(nil), keyPath...), fmt.Sprintf("%d", i))
				out[i] = r.walkValue(rv.Index(i).Interface(), nextPath, excluded, knownSecrets)
			}
			return out
		}
		return v
	}
}

// RedactHandoffContext redacts all string/slice fields of a 19-field HandoffContext and
// merges redacted pattern labels into ExcludedSecrets.
func (r *SecretRedactor) RedactHandoffContext(hc domain.HandoffContext, knownSecrets ...string) (domain.HandoffContext, []string) {
	excluded := map[string]struct{}{}
	for _, s := range hc.ExcludedSecrets {
		if s != "" {
			excluded[s] = struct{}{}
		}
	}
	redactStr := func(s string) string {
		red, labels := r.RedactString(s, knownSecrets...)
		for _, l := range labels {
			excluded[l] = struct{}{}
		}
		return red
	}
	redactPtr := func(p *string) *string {
		if p == nil {
			return nil
		}
		red := redactStr(*p)
		return &red
	}
	redactSlice := func(in []string) []string {
		out := make([]string, len(in))
		for i, item := range in {
			out[i] = redactStr(item)
		}
		return out
	}

	out := domain.HandoffContext{
		SchemaVersion:      hc.SchemaVersion,
		ConversationID:     redactStr(hc.ConversationID),
		TaskID:             redactStr(hc.TaskID),
		SourceRunID:        redactStr(hc.SourceRunID),
		Goal:               redactStr(hc.Goal),
		AcceptanceCriteria: redactSlice(hc.AcceptanceCriteria),
		UserConstraints:    redactSlice(hc.UserConstraints),
		Decisions:          redactSlice(hc.Decisions),
		ProjectID:          redactStr(hc.ProjectID),
		WorktreeID:         redactPtr(hc.WorktreeID),
		BaseCommit:         redactPtr(hc.BaseCommit),
		DiffArtifactID:     redactPtr(hc.DiffArtifactID),
		TestArtifactID:     redactPtr(hc.TestArtifactID),
		RecentSummary:      redactStr(hc.RecentSummary),
		OpenQuestions:      redactSlice(hc.OpenQuestions),
		NextActions:        redactSlice(hc.NextActions),
		PermissionMode:     redactStr(hc.PermissionMode),
		RiskFlags:          redactSlice(hc.RiskFlags),
	}
	if out.SchemaVersion == 0 {
		out.SchemaVersion = 1
	}
	merged := sortedKeys(excluded)
	if merged == nil {
		merged = []string{}
	}
	out.ExcludedSecrets = merged
	return out, merged
}

func isZeroValue(v any) bool {
	if v == nil {
		return true
	}
	if s, ok := v.(string); ok {
		return s == ""
	}
	return false
}

func sortedKeys(m map[string]struct{}) []string {
	if len(m) == 0 {
		return nil
	}
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// SecretBackend provides pluggable credential storage/lookup for KeychainStore.
type SecretBackend interface {
	SetSecret(ctx context.Context, service, account, secret string) error
	GetSecret(ctx context.Context, service, account string) (string, bool, error)
	DeleteSecret(ctx context.Context, service, account string) (bool, error)
}

// KeychainStore resolves credential references on-demand in memory without persisting raw secrets.
type KeychainStore struct {
	mode      string
	backend   SecretBackend
	validator *KeychainValidator
	mu        sync.RWMutex
	mockStore map[string]string
}

// NewKeychainStore creates a KeychainStore configured for mode ("mock", "macos", "custom", or "").
func NewKeychainStore(mode string, backend SecretBackend) *KeychainStore {
	resolvedMode := strings.ToLower(strings.TrimSpace(mode))
	if resolvedMode == "" {
		if env := strings.ToLower(strings.TrimSpace(os.Getenv("BOTVIS_KEYCHAIN_MODE"))); env != "" {
			resolvedMode = env
		} else if backend != nil {
			resolvedMode = "custom"
		} else if testing.Testing() {
			resolvedMode = "mock"
		} else if _, err := os.Stat("/usr/bin/security"); err == nil {
			resolvedMode = "macos"
		} else {
			resolvedMode = "mock"
		}
	}
	return &KeychainStore{
		mode:      resolvedMode,
		backend:   backend,
		validator: NewKeychainValidator(),
		mockStore: make(map[string]string),
	}
}

func mockKey(p ParsedCredentialRef) string {
	return p.Scheme + ":" + p.Service + ":" + p.Account
}

// SetSecret writes secret to the keychain/mock store for credentialRef.
func (k *KeychainStore) SetSecret(ctx context.Context, credentialRef, secret string) error {
	if secret == "" {
		return domain.NewValidationError("secret value must be non-empty")
	}
	parsed, err := ParseCredentialRef(credentialRef)
	if err != nil {
		return err
	}
	if parsed.Scheme == "env" {
		return domain.NewValidationError("cannot write secret to env credentialRef %q", credentialRef)
	}
	if k.backend != nil && parsed.Scheme == "keychain" {
		return k.backend.SetSecret(ctx, parsed.Service, parsed.Account, secret)
	}
	if k.mode != "macos" || parsed.Scheme != "keychain" {
		k.mu.Lock()
		k.mockStore[mockKey(parsed)] = secret
		k.mu.Unlock()
		return nil
	}

	tCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(tCtx, "/usr/bin/security", "add-generic-password", "-U", "-s", parsed.Service, "-a", parsed.Account, "-w", secret)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("macos keychain set failed: %v (%s)", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// GetSecret retrieves a secret by credentialRef (in-memory/keychain/env), returning ("", false, nil) if absent.
func (k *KeychainStore) GetSecret(ctx context.Context, credentialRef string) (string, bool, error) {
	parsed, err := ParseCredentialRef(credentialRef)
	if err != nil {
		return "", false, err
	}
	if parsed.Scheme == "env" {
		val, ok := os.LookupEnv(parsed.Account)
		if !ok || val == "" {
			return "", false, nil
		}
		return val, true, nil
	}
	if k.backend != nil && parsed.Scheme == "keychain" {
		return k.backend.GetSecret(ctx, parsed.Service, parsed.Account)
	}
	if k.mode != "macos" || parsed.Scheme != "keychain" {
		k.mu.RLock()
		val, ok := k.mockStore[mockKey(parsed)]
		k.mu.RUnlock()
		return val, ok && val != "", nil
	}

	tCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(tCtx, "/usr/bin/security", "find-generic-password", "-s", parsed.Service, "-a", parsed.Account, "-w")
	out, err := cmd.Output()
	if err != nil {
		return "", false, nil
	}
	val := strings.TrimRight(string(out), "\r\n")
	if val == "" {
		return "", false, nil
	}
	return val, true, nil
}

// HasSecret reports whether credentialRef has a resolvable secret or active provider session.
func (k *KeychainStore) HasSecret(ctx context.Context, credentialRef string) (bool, error) {
	parsed, err := ParseCredentialRef(credentialRef)
	if err != nil {
		return false, err
	}
	if parsed.Scheme == "provider-session" {
		return true, nil
	}
	_, ok, err := k.GetSecret(ctx, credentialRef)
	return ok, err
}

// DeleteSecret removes a secret from keychain/mock storage.
func (k *KeychainStore) DeleteSecret(ctx context.Context, credentialRef string) (bool, error) {
	parsed, err := ParseCredentialRef(credentialRef)
	if err != nil {
		return false, err
	}
	if parsed.Scheme == "env" {
		return false, nil
	}
	if k.backend != nil && parsed.Scheme == "keychain" {
		return k.backend.DeleteSecret(ctx, parsed.Service, parsed.Account)
	}
	if k.mode != "macos" || parsed.Scheme != "keychain" {
		k.mu.Lock()
		_, exists := k.mockStore[mockKey(parsed)]
		delete(k.mockStore, mockKey(parsed))
		k.mu.Unlock()
		return exists, nil
	}
	tCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(tCtx, "/usr/bin/security", "delete-generic-password", "-s", parsed.Service, "-a", parsed.Account)
	if err := cmd.Run(); err != nil {
		return false, nil
	}
	return true, nil
}

// KnownMockSecrets returns a snapshot of in-memory mock secrets for redaction scrubbing.
func (k *KeychainStore) KnownMockSecrets() []string {
	k.mu.RLock()
	defer k.mu.RUnlock()
	out := make([]string, 0, len(k.mockStore))
	for _, v := range k.mockStore {
		if len(v) >= 4 {
			out = append(out, v)
		}
	}
	return out
}
