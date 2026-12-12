package governance

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

func setupV02GovernanceEnv(t *testing.T) (*store.Store, *Service, string) {
	t.Helper()
	dataDir := t.TempDir()
	cfg := config.Config{
		DataDir:          dataDir,
		BaseDir:          dataDir,
		DataDirSource:    "cli_arg",
		OutsideAppBundle: true,
	}
	cfg.FillDerivedPaths()
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs: %v", err)
	}
	st, err := store.Open(context.Background(), store.Options{
		DataDir:      cfg.DataDir,
		DBPath:       cfg.DBPath,
		AssetsDir:    cfg.AssetsDir,
		ArtifactsDir: cfg.ArtifactsDir,
		BackupsDir:   cfg.BackupsDir,
	})
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	svc := NewService(st, cfg)
	// Insert a test bot directly for governance tests.
	now := "2026-01-01T00:00:00Z"
	_, err = st.DB().ExecContext(
		context.Background(),
		`INSERT INTO bots (id, name, role, enabled, instructions, project_scope_json, skill_ids, memory_policy_json, created_at, updated_at)
		 VALUES ('bot-evo', 'EvoBot', '', 1, 'Help maintain repos.', '{"mode":"all"}', '[]',
		 '{"autoRecordRoutineFacts":true,"confirmOnConflictUpdate":true,"confirmOnForget":true,"confirmOnCrossProjectPromote":true}', ?, ?)`,
		now, now,
	)
	if err != nil {
		t.Fatalf("insert test bot: %v", err)
	}
	return st, svc, dataDir
}

func TestFourTierMemoryAutoRecordProposalsAndSkills(t *testing.T) {
	ctx := context.Background()
	_, svc, _ := setupV02GovernanceEnv(t)

	bot := domain.BotProfile{
		ID:           "bot-evo",
		Name:         "EvoBot",
		MemoryPolicy: &domain.BotMemoryPolicy{AutoRecordRoutineFacts: true, ConfirmOnConflictUpdate: true, ConfirmOnForget: true, ConfirmOnCrossProjectPromote: true},
	}

	// 1. Silent auto-record of a routine low-risk fact.
	mem1, prop1, err := svc.AutoRecordRoutineMemory(ctx, bot, domain.SaveMemoryInput{
		Scope:      "bot",
		Category:   "preference",
		RecallMode: "on_demand",
		Content:    "Always use pnpm for JavaScript repositories",
	})
	if err != nil || mem1 == nil || prop1 != nil {
		t.Fatalf("expected silent auto-record without proposal, got mem=%+v prop=%+v err=%v", mem1, prop1, err)
	}
	if mem1.CreatedBy != "bot_auto" || mem1.Status != "active" {
		t.Fatalf("unexpected auto-recorded memory fields: %+v", mem1)
	}

	// 2. Conflicting preference triggers a pending MemoryProposal instead of silent overwrite!
	mem2, prop2, err := svc.AutoRecordRoutineMemory(ctx, bot, domain.SaveMemoryInput{
		Scope:    "bot",
		Category: "preference",
		Content:  "Switch all JavaScript repositories to bun instead",
	})
	if err != nil || mem2 != nil || prop2 == nil {
		t.Fatalf("expected conflict to generate pending proposal, got mem=%+v prop=%+v err=%v", mem2, prop2, err)
	}
	if prop2.Action != "update" || prop2.TargetMemoryID == nil || *prop2.TargetMemoryID != mem1.ID {
		t.Fatalf("unexpected conflict proposal: %+v", prop2)
	}

	// 3. Accept the update proposal -> old memory becomes superseded, new memory supersedes old!
	resUpd, err := svc.ResolveMemoryProposal(ctx, "bot-evo", prop2.ID, domain.ResolveMemoryProposalInput{
		Decision: "accept",
	})
	if err != nil || resUpd.Memory == nil {
		t.Fatalf("ResolveMemoryProposal accept failed: %+v err=%v", resUpd, err)
	}
	if resUpd.Memory.SupersedesMemoryID == nil || *resUpd.Memory.SupersedesMemoryID != mem1.ID || resUpd.Memory.RecallMode != "on_demand" {
		t.Fatalf("expected supersedesMemoryId=%s, got %+v", mem1.ID, resUpd.Memory)
	}
	activeMems, err := svc.ListMemories(ctx, domain.MemoryFilter{BotID: "bot-evo", Scope: "bot", Status: "active"})
	if err != nil || len(activeMems) != 1 || activeMems[0].ID != resUpd.Memory.ID {
		t.Fatalf("expected only 1 active bot memory after supersede, got %+v err=%v", activeMems, err)
	}

	// 4. Promote to skill proposal creates a BotSkill and attaches it to the Bot.
	skillName := "Container Health Triage"
	propSkill, err := svc.CreateMemoryProposal(ctx, "bot-evo", domain.CreateMemoryProposalInput{
		Action:            "promote_to_skill",
		TargetScope:       "skill",
		ProposedSkillName: &skillName,
		ProposedContent:   "1. Check container status\n2. Inspect health probe logs",
		Reason:            "Reusable across all projects",
	})
	if err != nil {
		t.Fatalf("CreateMemoryProposal promote_to_skill: %v", err)
	}
	resSkill, err := svc.ResolveMemoryProposal(ctx, "bot-evo", propSkill.ID, domain.ResolveMemoryProposalInput{
		Decision: "accept",
	})
	if err != nil || resSkill.Skill == nil || resSkill.Skill.Name != skillName {
		t.Fatalf("expected promoted BotSkill, got %+v err=%v", resSkill, err)
	}

	// 5. Forget proposal marks memory as forgotten.
	propForget, err := svc.CreateMemoryProposal(ctx, "bot-evo", domain.CreateMemoryProposalInput{
		Action:         "forget",
		TargetScope:    "bot",
		TargetMemoryID: &resUpd.Memory.ID,
		Reason:         "Outdated rule",
	})
	if err != nil {
		t.Fatal(err)
	}
	resForget, err := svc.ResolveMemoryProposal(ctx, "bot-evo", propForget.ID, domain.ResolveMemoryProposalInput{
		Decision: "accept",
	})
	if err != nil || resForget.Memory == nil || resForget.Memory.Status != "forgotten" {
		t.Fatalf("expected forgotten memory, got %+v err=%v", resForget, err)
	}
}

func TestContextAssemblerPrecedenceAndThreeTierConflicts(t *testing.T) {
	ctx := context.Background()
	_, svc, _ := setupV02GovernanceEnv(t)

	projID := "proj-web-a"

	// Create a Skill defaulting to pnpm.
	sk, err := svc.CreateSkill(ctx, "bot-evo", domain.CreateSkillInput{
		Name:        "Frontend Build SOP",
		Description: "Standard frontend build",
		Triggers:    []string{"build", "frontend"},
		Content:     "Run pnpm install and pnpm build.",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Tier 1: Project memory overrides Skill default (yarn vs pnpm) -> auto_resolved with note!
	_, err = svc.SaveMemory(ctx, domain.SaveMemoryInput{
		BotID:     "bot-evo",
		Scope:     "project",
		ProjectID: &projID,
		Category:  "fact",
		Content:   "This repository requires yarn for builds.",
		CreatedBy: "user",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Tier 2: userLocked Bot memory contradicts Skill (bun vs pnpm) -> soft_conflict pending!
	bmSoft, err := svc.SaveMemory(ctx, domain.SaveMemoryInput{
		BotID:      "bot-evo",
		Scope:      "bot",
		Category:   "preference",
		Content:    "Use bun globally across all sites.",
		UserLocked: true,
		CreatedBy:  "user",
	})
	if err != nil {
		t.Fatal(err)
	}

	assembled, err := svc.AssembleBotContext(ctx, "bot-evo", domain.AssembleContextInput{
		ProjectID:   &projID,
		UserMessage: "build frontend",
	})
	if err != nil {
		t.Fatalf("AssembleBotContext failed: %v", err)
	}
	wantOrder := []string{"guardrails", "current_turn_and_conversation", "project_memory", "skill", "bot_memory"}
	if strings.Join(assembled.PrecedenceOrder, ",") != strings.Join(wantOrder, ",") {
		t.Fatalf("unexpected precedence order: %v", assembled.PrecedenceOrder)
	}
	if len(assembled.AutoOverrideNotes) == 0 {
		t.Fatalf("expected Tier 1 auto override note for project memory vs skill")
	}

	var hasTier1, hasTier2 bool
	for _, c := range assembled.Conflicts {
		if c.Tier == "local_override" && c.Status == "auto_resolved" && !c.Blocking {
			hasTier1 = true
		}
		if c.Tier == "soft_conflict" && c.Status == "pending" && !c.Blocking {
			hasTier2 = true
		}
	}
	if !hasTier1 || !hasTier2 {
		t.Fatalf("expected both Tier 1 (local_override) and Tier 2 (soft_conflict), got %+v", assembled.Conflicts)
	}

	// Resolve Tier 2 conflict by preferring memory and updating the Skill.
	resConf, err := svc.ResolveContextConflict(ctx, "bot-evo", domain.ResolveConflictInput{
		Choice:   "prefer_memory_update_skill",
		MemoryID: &bmSoft.ID,
		SkillID:  &sk.ID,
	})
	if err != nil || !resConf.OK || resConf.UpdatedSkill == nil {
		t.Fatalf("ResolveContextConflict failed: %+v err=%v", resConf, err)
	}
	if !strings.Contains(resConf.UpdatedSkill.Content, "bun") {
		t.Fatalf("expected updated skill to incorporate bot memory, got %q", resConf.UpdatedSkill.Content)
	}

	// Tier 3: High-risk conflict (production deploy contradiction) blocks execution!
	_, err = svc.CreateSkill(ctx, "bot-evo", domain.CreateSkillInput{
		Name:     "Prod Deploy SOP",
		Triggers: []string{"deploy"},
		Content:  "Deploy production using docker build directly on host.",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.SaveMemory(ctx, domain.SaveMemoryInput{
		BotID:      "bot-evo",
		Scope:      "bot",
		Category:   "constraint",
		Content:    "Never deploy production using docker build; always use cnb pipeline.",
		UserLocked: true,
		CreatedBy:  "user",
	})
	if err != nil {
		t.Fatal(err)
	}

	assembledHR, err := svc.AssembleBotContext(ctx, "bot-evo", domain.AssembleContextInput{
		UserMessage: "deploy production",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !assembledHR.BlockedByHighRiskConflict {
		t.Fatalf("expected BlockedByHighRiskConflict=true, conflicts=%+v", assembledHR.Conflicts)
	}
}

func TestMemoryRecallIgnoresUnrelatedFactsAndRetainsRules(t *testing.T) {
	ctx := context.Background()
	_, svc, _ := setupV02GovernanceEnv(t)
	for _, entry := range []domain.SaveMemoryInput{
		{Category: "preference", Content: "Prefer concise replies"},
		{Category: "constraint", Content: "Do not edit release notes"},
		{Category: "constraint", Content: "Never delete backups", UserLocked: true, RecallMode: "on_demand"},
		{Category: "fact", Content: "Old reminder", UserLocked: true, RecallMode: "on_demand"},
		{Category: "fact", UserLocked: true, Content: "Locked fact"},
		{Category: "fact", Content: "缓存目录设在临时盘"},
		{Category: "lesson", Content: "Use sandbox for Stripe integration"},
		{Category: "fact", Content: "Other context", ConversationID: new("other"), Scope: "conversation", RecallMode: "always"},
	} {
		entry.BotID = "bot-evo"
		if _, err := svc.SaveMemory(ctx, entry); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ message, match string }{
		{"", ""},
		{"where are the docs?", ""},
		{"如何清理缓存？", "缓存目录设在临时盘"},
		{"check STRIPE logs", "Use sandbox for Stripe integration"},
	} {
		assembled, err := svc.AssembleBotContext(ctx, "bot-evo", domain.AssembleContextInput{
			ConversationID: new("current"),
			UserMessage:    tc.message,
		})
		if err != nil {
			t.Fatal(err)
		}
		if len(assembled.BotMemories) == 0 || assembled.BotMemories[0].Content != "Never delete backups" {
			t.Fatalf("locked constraint must come first: %+v", assembled.BotMemories)
		}
		want := map[string]bool{"Prefer concise replies": true, "Do not edit release notes": true, "Locked fact": true, "Never delete backups": true}
		if tc.match != "" {
			want[tc.match] = true
		}
		for _, m := range assembled.BotMemories {
			if !want[m.Content] {
				t.Fatalf("unexpected memory %q for %q", m.Content, tc.message)
			}
			delete(want, m.Content)
		}
		if len(want) != 0 || len(assembled.ConversationMemories) != 0 {
			t.Fatalf("missing memories %v or mismatched conversation for %q: %+v", want, tc.message, assembled)
		}
	}
	for _, suffix := range []string{"A", "B", "C", "D", "E", strings.Repeat("长", 1400)} {
		if _, err := svc.SaveMemory(ctx, domain.SaveMemoryInput{BotID: "bot-evo", Content: "Billing " + suffix}); err != nil {
			t.Fatal(err)
		}
	}
	limited, err := svc.AssembleBotContext(ctx, "bot-evo", domain.AssembleContextInput{UserMessage: "Billing"})
	if err != nil || len(limited.BotMemories) != 8 {
		t.Fatalf("expected four always and four relevant memories, got %d, err=%v", len(limited.BotMemories), err)
	}
	for _, m := range limited.BotMemories {
		if strings.Contains(m.Content, "长") {
			t.Fatal("oversized memory displaced a matching short fact")
		}
	}
	for _, word := range []string{"甲", "乙"} {
		_, err := svc.SaveMemory(ctx, domain.SaveMemoryInput{
			BotID: "bot-evo", Scope: "conversation", ConversationID: new("current"),
			Content: "路线图" + strings.Repeat(word, 700),
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	scoped, err := svc.AssembleBotContext(ctx, "bot-evo", domain.AssembleContextInput{
		ConversationID: new("current"), UserMessage: "路线图",
	})
	if err != nil || len(scoped.ConversationMemories) != 1 {
		t.Fatalf("expected one matching conversation memory within budget, got %d, err=%v", len(scoped.ConversationMemories), err)
	}
}

func TestExternalDataDirStatusAndMigrationBundle(t *testing.T) {
	ctx := context.Background()
	st, svc, _ := setupV02GovernanceEnv(t)

	// Add a secret metadata ref (no plaintext) and a missing project path.
	now := "2026-01-01T00:00:00Z"
	_, err := st.DB().ExecContext(ctx,
		`INSERT INTO secret_metadata (id, key, secret_ref, label, kind, scope, created_at, updated_at)
		 VALUES ('sec-1', 'cf/token', 'secret://cf/token', 'CF Token', 'token', 'global', ?, ?)`,
		now, now,
	)
	if err != nil {
		t.Fatal(err)
	}
	_, err = st.DB().ExecContext(ctx,
		`INSERT INTO projects (id, root_group_id, host_id, stable_key, name, real_path, workspace_root, scan_fingerprint, kind, status, created_at, updated_at)
		 VALUES ('proj-ghost', 'rg-1', 'local', 'local::/nonexistent/botvis/ghost::', 'ghost', '/nonexistent/botvis/ghost', '/nonexistent/botvis/ghost', 'fp', 'web', 'active', ?, ?)`,
		now, now,
	)
	if err != nil {
		t.Fatal(err)
	}

	status, err := svc.GetExternalDataDirStatus(ctx)
	if err != nil {
		t.Fatalf("GetExternalDataDirStatus failed: %v", err)
	}
	if !status.UpgradeSafe || status.SchemaVersion != 2 || status.SecretCount != 1 {
		t.Fatalf("unexpected dataDir status: %+v", status)
	}

	exported, err := svc.ExportMigrationBundle(ctx)
	if err != nil {
		t.Fatalf("ExportMigrationBundle failed: %v", err)
	}
	if !exported.Bundle.ExcludedPlaintextSecrets || len(exported.Bundle.Bots) != 2 || len(exported.Bundle.SecretRefs) != 1 {
		t.Fatalf("unexpected migration bundle: %+v", exported.Bundle)
	}

	// Import into a brand-new empty DB and verify missingProjects & missingSecretRefs detection.
	dstDir := t.TempDir()
	dstStore, err := store.Open(ctx, store.Options{
		DataDir:   dstDir,
		DBPath:    filepath.Join(dstDir, "state", "botvis.db"),
		AssetsDir: filepath.Join(dstDir, "assets"),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer dstStore.Close()
	dstSvc := NewService(dstStore)

	rep, err := dstSvc.ImportMigrationBundle(ctx, domain.ImportMigrationInput{
		Bundle:        exported.Bundle,
		ValidatePaths: true,
	})
	if err != nil {
		t.Fatalf("ImportMigrationBundle failed: %v", err)
	}
	if rep.BotsImported != 2 || len(rep.MissingProjects) != 1 || len(rep.MissingSecretRefs) != 1 {
		t.Fatalf("unexpected migration import report: %+v", rep)
	}
	if rep.MissingSecretRefs[0] != "secret://cf/token" {
		t.Fatalf("expected missing secretRef secret://cf/token, got %v", rep.MissingSecretRefs)
	}
}
