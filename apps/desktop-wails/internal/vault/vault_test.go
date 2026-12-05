package vault

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func openVaultTestEnv(t *testing.T) (*store.Store, *Service, string) {
	t.Helper()
	dataDir := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DataDir: dataDir,
		DBPath:  filepath.Join(dataDir, "state", "botvis.db"),
	})
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	vaultPath := filepath.Join(dataDir, "vault", "secrets.vault.enc")
	svc := NewService(st, Options{VaultPath: vaultPath})
	return st, svc, vaultPath
}

func TestVaultEncryptPermissionsAndEphemeralResolve(t *testing.T) {
	ctx := context.Background()
	_, svc, vaultPath := openVaultTestEnv(t)

	botA := "bot-a"
	botB := "bot-b"
	skillDeploy := "skill-deploy"
	plaintext := "cf_live_super_secret_token_987654321"

	sec, err := svc.CreateSecret(ctx, domain.CreateSecretInput{
		Key:             "cloudflare/api-token",
		Label:           "Cloudflare API Token",
		Value:           plaintext,
		Kind:            "token",
		Scope:           "bot",
		BotID:           &botA,
		AllowedBotIDs:   []string{botA},
		AllowedSkillIDs: []string{skillDeploy},
		RequireApproval: true,
	})
	if err != nil {
		t.Fatalf("CreateSecret failed: %v", err)
	}
	if sec.SecretRef != "secret://cloudflare/api-token" {
		t.Fatalf("unexpected secretRef: %q", sec.SecretRef)
	}

	// Verify file/dir permissions and that plaintext never appears on disk.
	dirInfo, err := os.Stat(filepath.Dir(vaultPath))
	if err != nil || dirInfo.Mode().Perm() != 0o700 {
		t.Fatalf("expected vault dir 0700, got %v err=%v", dirInfo.Mode().Perm(), err)
	}
	fileInfo, err := os.Stat(vaultPath)
	if err != nil || fileInfo.Mode().Perm() != 0o600 {
		t.Fatalf("expected vault file 0600, got %v err=%v", fileInfo.Mode().Perm(), err)
	}
	rawDisk, err := os.ReadFile(vaultPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawDisk), plaintext) {
		t.Fatalf("plaintext secret leaked into vault file on disk")
	}

	// Wrong bot is denied.
	if _, err := svc.ResolveSecret(ctx, domain.ResolveSecretInput{
		SecretRef: sec.SecretRef,
		BotID:     &botB,
		SkillID:   &skillDeploy,
		Approved:  true,
	}); err == nil {
		t.Fatalf("expected wrong bot resolution to be denied")
	}

	// Unapproved call is denied when requireApproval=true.
	if _, err := svc.ResolveSecret(ctx, domain.ResolveSecretInput{
		SecretRef: sec.SecretRef,
		BotID:     &botA,
		SkillID:   &skillDeploy,
		Approved:  false,
	}); err == nil {
		t.Fatalf("expected unapproved resolution to be denied")
	}

	// Authorized + approved call succeeds and redactor scrubs output.
	resolved, err := svc.ResolveSecret(ctx, domain.ResolveSecretInput{
		SecretRef: sec.SecretRef,
		BotID:     &botA,
		SkillID:   &skillDeploy,
		Approved:  true,
	})
	if err != nil {
		t.Fatalf("expected authorized resolution to succeed: %v", err)
	}
	if resolved.Value != plaintext {
		t.Fatalf("decrypted value mismatch")
	}
	scrubbed := resolved.Redact("curl -H 'Authorization: " + plaintext + "' https://api.cloudflare.com")
	if strings.Contains(scrubbed, plaintext) || !strings.Contains(scrubbed, "[REDACTED:cloudflare/api-token]") {
		t.Fatalf("redactor failed to scrub secret: %q", scrubbed)
	}

	// Verify audit logs recorded create, denies, and resolve without plaintext.
	logs, err := svc.ListSecretAccessLogs(ctx, sec.ID, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(logs) < 4 {
		t.Fatalf("expected >=4 access logs (create, 2x deny, resolve), got %d", len(logs))
	}
	for _, l := range logs {
		if l.Reason != nil && strings.Contains(*l.Reason, plaintext) {
			t.Fatalf("plaintext leaked into access log")
		}
	}
}

func TestVaultEncryptedExportImportAndDotEnvStrategies(t *testing.T) {
	ctx := context.Background()
	_, srcVault, _ := openVaultTestEnv(t)

	_, err := srcVault.CreateSecret(ctx, domain.CreateSecretInput{
		Key:   "openai/api-key",
		Label: "OpenAI Key",
		Value: "sk-test-1234567890abcdef1234",
		Kind:  "api_key",
		Scope: "global",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = srcVault.CreateSecret(ctx, domain.CreateSecretInput{
		Key:   "db/password",
		Label: "DB Password",
		Value: "s3cr3t-db-pass!",
		Kind:  "password",
		Scope: "global",
	})
	if err != nil {
		t.Fatal(err)
	}

	exported, err := srcVault.ExportVault(ctx, "migration-pass-2026")
	if err != nil {
		t.Fatalf("ExportVault failed: %v", err)
	}
	if exported.Envelope.Format != "botvis-vault-enc-v1" || exported.Envelope.KDF != "scrypt" || exported.Envelope.SecretCount != 2 {
		t.Fatalf("unexpected export envelope: %+v", exported.Envelope)
	}
	envJSON, err := json.Marshal(exported.Envelope)
	if err != nil {
		t.Fatal(err)
	}

	// Import into a brand new vault with its own local master key.
	_, dstVault, _ := openVaultTestEnv(t)

	// Wrong passphrase fails.
	if _, err := dstVault.PreviewImportVault(ctx, domain.ImportVaultInput{
		Format:     "botvis_vault",
		Payload:    string(envJSON),
		Passphrase: "wrong-password",
	}); err == nil {
		t.Fatalf("expected wrong passphrase preview to fail")
	}

	preview, err := dstVault.PreviewImportVault(ctx, domain.ImportVaultInput{
		Format:     "botvis_vault",
		Payload:    string(envJSON),
		Passphrase: "migration-pass-2026",
		Strategy:   "skip",
	})
	if err != nil {
		t.Fatalf("PreviewImportVault failed: %v", err)
	}
	if preview.Total != 2 || preview.NewCount != 2 || preview.ConflictCount != 0 {
		t.Fatalf("unexpected preview counts: %+v", preview)
	}

	res, err := dstVault.ImportVault(ctx, domain.ImportVaultInput{
		Format:     "botvis_vault",
		Payload:    string(envJSON),
		Passphrase: "migration-pass-2026",
		Strategy:   "skip",
	})
	if err != nil || res.Imported != 2 {
		t.Fatalf("ImportVault failed: res=%+v err=%v", res, err)
	}

	resolved, err := dstVault.ResolveSecret(ctx, domain.ResolveSecretInput{SecretRef: "secret://db/password"})
	if err != nil || resolved.Value != "s3cr3t-db-pass!" {
		t.Fatalf("re-encrypted secret value mismatch: val=%q err=%v", resolved.Value, err)
	}

	// Test .env import with skip, rename, and overwrite strategies.
	dotenv := "# Production env\nexport DB_URL=\"postgres://user:pass@host/db\"\ndb/password=new-overwritten-pass\n"
	prevDot, err := dstVault.PreviewImportVault(ctx, domain.ImportVaultInput{
		Format:   "dotenv",
		Payload:  dotenv,
		Strategy: "rename",
	})
	if err != nil {
		t.Fatalf("dotenv preview failed: %v", err)
	}
	if prevDot.ConflictCount != 1 || prevDot.NewCount != 1 {
		t.Fatalf("unexpected dotenv preview: %+v", prevDot)
	}

	resRename, err := dstVault.ImportVault(ctx, domain.ImportVaultInput{
		Format:   "dotenv",
		Payload:  dotenv,
		Strategy: "rename",
	})
	if err != nil || resRename.Imported != 1 || resRename.Renamed != 1 {
		t.Fatalf("dotenv rename import failed: res=%+v err=%v", resRename, err)
	}

	renamedSec, err := dstVault.ResolveSecret(ctx, domain.ResolveSecretInput{SecretRef: "secret://db/password-imported"})
	if err != nil || renamedSec.Value != "new-overwritten-pass" {
		t.Fatalf("expected renamed secret to hold new value: %q err=%v", renamedSec.Value, err)
	}

	resOverwrite, err := dstVault.ImportVault(ctx, domain.ImportVaultInput{
		Format:   "dotenv",
		Payload:  "db/password=final-pass\n",
		Strategy: "overwrite",
	})
	if err != nil || resOverwrite.Overwritten != 1 {
		t.Fatalf("dotenv overwrite import failed: res=%+v err=%v", resOverwrite, err)
	}
	overSec, err := dstVault.ResolveSecret(ctx, domain.ResolveSecretInput{SecretRef: "secret://db/password"})
	if err != nil || overSec.Value != "final-pass" {
		t.Fatalf("expected overwritten secret value 'final-pass', got %q err=%v", overSec.Value, err)
	}
}
