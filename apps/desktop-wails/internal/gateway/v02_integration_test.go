package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/auth"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/config"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/discovery"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/execution"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/governance"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/inbox"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/router"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/scheduler"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/vault"
)

type realControlPlane struct {
	domain.DiscoveryService
	domain.RouterService
	domain.InboxService
	domain.SchedulerService
	domain.ExecutionService
	domain.GovernanceService
	domain.VaultService
	st *store.Store
}

func (r *realControlPlane) Close() error { return r.st.Close() }

func newRealTestGateway(t *testing.T) (*Server, *store.Store, string) {
	t.Helper()
	ctx := context.Background()
	dataDir := t.TempDir()
	cfg := config.Config{
		DataDir:       dataDir,
		DataDirSource: "cli_arg",
		Host:          "127.0.0.1",
		Port:          0,
		Standalone:    true,
	}
	cfg.FillDerivedPaths()
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs: %v", err)
	}
	st, err := store.Open(ctx, store.Options{
		DBPath:       cfg.DBPath,
		DataDir:      cfg.DataDir,
		AssetsDir:    cfg.AssetsDir,
		BackupsDir:   cfg.BackupsDir,
		ArtifactsDir: cfg.ArtifactsDir,
	})
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	authSvc := auth.NewService(st, "real-v02-test-secret")
	discSvc := discovery.NewService(st, "local")
	routerSvc := router.NewService(st, discSvc)
	execSvc := execution.NewService(st)
	govSvc := governance.NewService(st, cfg)
	vaultSvc := vault.NewService(st, vault.Options{VaultPath: cfg.VaultPath})
	inboxSvc := inbox.NewService(st, inbox.WithRouter(routerSvc), inbox.WithExecution(execSvc), inbox.WithGovernance(govSvc))
	schedSvc := scheduler.NewService(st, inboxSvc, scheduler.WithRouter(routerSvc), scheduler.WithGovernance(govSvc))

	cp := &realControlPlane{
		DiscoveryService:  discSvc,
		RouterService:     routerSvc,
		InboxService:      inboxSvc,
		SchedulerService:  schedSvc,
		ExecutionService:  execSvc,
		GovernanceService: govSvc,
		VaultService:      vaultSvc,
		st:                st,
	}
	srv := NewServer(Options{
		ControlPlane: cp,
		Store:        st,
		Auth:         authSvc,
		Cfg:          cfg,
	})
	return srv, st, authSvc.CurrentBootstrapToken()
}

func TestMemoryRoutesUseOnlyTheManagedSharedDatabase(t *testing.T) {
	cfg := config.Config{DataDir: t.TempDir()}
	cfg.FillDerivedPaths()
	if !sharesChatMemory(cfg, "managed") || sharesChatMemory(cfg, "external") || sharesChatMemory(cfg, "standalone") {
		t.Fatal("only the managed Node process shares desktop memory")
	}
	cfg.DBPath += ".custom"
	if sharesChatMemory(cfg, "managed") {
		t.Fatal("an explicit desktop DB override must keep memory requests local")
	}
}

func TestStandaloneMemoryCaptureCategories(t *testing.T) {
	srv, _, tok := newRealTestGateway(t)
	for _, tc := range []struct{ message, category string }{
		{"记住：绿茶放在茶水间", "fact"},
		{"我偏好使用中文写周报", "preference"},
		{"Remember that never edit protected files", "constraint"},
		{"你记住刚才的内容了吗？", ""},
		{"记住了吗", ""},
		{"记住：", ""},
	} {
		res := doJSONReq(t, srv.Handler(), http.MethodPost, botvisBasePath+"/conversations/conv-default/messages", tok, map[string]any{"content": tc.message})
		var result domain.SendMessageResult
		if err := json.Unmarshal(res.Body.Bytes(), &result); err != nil || res.Code != http.StatusCreated {
			t.Fatalf("send message: %s", res.Body.String())
		}
		entries := result.AutoRecordedMemories
		if tc.category == "" && len(entries) == 0 {
			continue
		}
		if len(entries) != 1 || entries[0].Category != tc.category {
			t.Fatalf("unexpected automatic memory for %q: %+v", tc.message, entries)
		}
	}
}

func TestGatewayV02FullStackFlow(t *testing.T) {
	srv, _, tok := newRealTestGateway(t)
	h := srv.Handler()

	// 1. Fresh DB seeds 1 default personal Bot ("bot-default") + 1 unbound conversation ("conv-default"),
	// provides optional templates, and reports upgrade-safe data dir.
	rBots := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/bots", tok, nil)
	if rBots.Code != http.StatusOK {
		t.Fatalf("GET /bots failed: %d: %s", rBots.Code, rBots.Body.String())
	}
	var initialBots struct {
		Bots []domain.BotRosterItem `json:"bots"`
	}
	if err := json.Unmarshal(rBots.Body.Bytes(), &initialBots); err != nil {
		t.Fatalf("decode initial bots: %v", err)
	}
	if len(initialBots.Bots) != 1 || initialBots.Bots[0].ID != "bot-default" || initialBots.Bots[0].Name != "Botvis" {
		t.Fatalf("expected 1 default personal bot (bot-default), got: %+v", initialBots.Bots)
	}

	rConvs := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/conversations?botId=bot-default", tok, nil)
	if rConvs.Code != http.StatusOK || !strings.Contains(rConvs.Body.String(), `"id":"conv-default"`) {
		t.Fatalf("expected seeded unbound conv-default for bot-default, got %d: %s", rConvs.Code, rConvs.Body.String())
	}

	// Default bot is editable and deletable (and stays deleted).
	rDelDef := doJSONReq(t, h, http.MethodDelete, botvisBasePath+"/bots/bot-default", tok, nil)
	if rDelDef.Code != http.StatusOK {
		t.Fatalf("DELETE /bots/bot-default failed: %d %s", rDelDef.Code, rDelDef.Body.String())
	}
	rBotsAfterDel := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/bots", tok, nil)
	if rBotsAfterDel.Code != http.StatusOK || strings.TrimSpace(rBotsAfterDel.Body.String()) != `{"bots":[]}` {
		t.Fatalf("expected 0 bots after deleting default bot, got %d: %s", rBotsAfterDel.Code, rBotsAfterDel.Body.String())
	}

	rTemplates := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/bot-templates", tok, nil)
	if rTemplates.Code != http.StatusOK || !strings.Contains(rTemplates.Body.String(), `"templates":[`) {
		t.Fatalf("GET /bot-templates failed: %d %s", rTemplates.Code, rTemplates.Body.String())
	}

	rDataDir := doJSONReq(t, h, http.MethodGet, botvisBasePath+"/system/data-dir", tok, nil)
	if rDataDir.Code != http.StatusOK {
		t.Fatalf("GET /system/data-dir failed: %d %s", rDataDir.Code, rDataDir.Body.String())
	}
	var ddResp struct {
		DataDir domain.ExternalDataDirStatus `json:"dataDir"`
	}
	if err := json.Unmarshal(rDataDir.Body.Bytes(), &ddResp); err != nil {
		t.Fatalf("decode data-dir: %v", err)
	}
	if !ddResp.DataDir.UpgradeSafe || ddResp.DataDir.SchemaVersion < 2 {
		t.Fatalf("unexpected dataDir status: %+v", ddResp.DataDir)
	}

	// 2. Create custom Bot (no static role required) + unbound Bot chat.
	rCreateBot := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/bots", tok, map[string]any{
		"name":            "Release Coach",
		"customRoleLabel": "Release Manager",
		"instructions":    "Help coordinate releases and keep notes clean.",
		"projectScope":    map[string]any{"mode": "all"},
	})
	if rCreateBot.Code != http.StatusCreated {
		t.Fatalf("POST /bots failed: %d %s", rCreateBot.Code, rCreateBot.Body.String())
	}
	var botResp struct {
		Bot domain.BotProfile `json:"bot"`
	}
	if err := json.Unmarshal(rCreateBot.Body.Bytes(), &botResp); err != nil {
		t.Fatalf("decode bot: %v", err)
	}
	botID := botResp.Bot.ID
	if botID == "" {
		t.Fatalf("expected non-empty bot ID")
	}

	rConv := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/conversations", tok, map[string]any{
		"title": "Release Chat",
		"botId": botID,
		"scope": "bot",
	})
	if rConv.Code != http.StatusCreated {
		t.Fatalf("POST /conversations failed: %d %s", rConv.Code, rConv.Body.String())
	}
	var convResp struct {
		Conversation domain.Conversation `json:"conversation"`
	}
	_ = json.Unmarshal(rConv.Body.Bytes(), &convResp)

	rMsg := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/conversations/"+convResp.Conversation.ID+"/messages", tok, map[string]any{
		"content": "Help me brainstorm our Q3 team priorities and weekly communication cadence",
	})
	if rMsg.Code != http.StatusCreated {
		t.Fatalf("POST /conversations/{id}/messages failed: %d %s", rMsg.Code, rMsg.Body.String())
	}
	var msgResp domain.SendMessageResult
	_ = json.Unmarshal(rMsg.Body.Bytes(), &msgResp)
	if msgResp.RoutePlan.Status != "ready" || msgResp.RoutePlan.TaskScope != "bot" {
		t.Fatalf("expected unbound bot chat ready without forced project picker, got %+v", msgResp.RoutePlan)
	}

	// 3. Memory + Proposal promote_to_skill + Context Preview.
	rMem := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/bots/"+botID+"/memories", tok, map[string]any{
		"scope":           "bot",
		"category":        "fact",
		"recallMode":      "always",
		"topics":          []string{" 发布 / ｉＯＳ ", "发布/iOS"},
		"linkedEntityIds": []string{"ent-store"},
		"summary":         "Always use conventional commits",
		"content":         "Always use conventional commit prefixes in changelogs.",
	})
	if rMem.Code != http.StatusCreated {
		t.Fatalf("POST /bots/{id}/memories failed: %d %s", rMem.Code, rMem.Body.String())
	}
	var saved struct {
		Memory domain.BotMemoryEntry `json:"memory"`
	}
	if err := json.Unmarshal(rMem.Body.Bytes(), &saved); err != nil || saved.Memory.RecallMode != "always" {
		t.Fatalf("expected explicit recall mode: %s", rMem.Body.String())
	}
	hasLinks := func(body string) bool {
		return strings.Contains(body, `"topics":["发布/iOS"]`) && strings.Contains(body, `"linkedEntityIds":["ent-store"]`)
	}
	if !hasLinks(rMem.Body.String()) {
		t.Fatalf("missing normalized memory links: %s", rMem.Body.String())
	}
	other := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/bots/"+botID+"/memories", tok, map[string]any{
		"scope": "bot", "content": "Keep a local backup",
	})
	if other.Code != http.StatusCreated || strings.Contains(other.Body.String(), saved.Memory.ID) {
		t.Fatalf("separate inline memories must retain their own modes: %s", other.Body.String())
	}

	rProp := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/bots/"+botID+"/memory-proposals", tok, map[string]any{
		"action":            "promote_to_skill",
		"targetScope":       "skill",
		"proposedSkillName": "Release Checklist",
		"proposedContent":   "1. Run tests\n2. Tag release\n3. Draft changelog",
		"reason":            "Repeated release workflow",
	})
	if rProp.Code != http.StatusCreated {
		t.Fatalf("POST /bots/{id}/memory-proposals failed: %d %s", rProp.Code, rProp.Body.String())
	}
	var propResp struct {
		Proposal domain.MemoryProposal `json:"proposal"`
	}
	_ = json.Unmarshal(rProp.Body.Bytes(), &propResp)

	rResolve := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/bots/"+botID+"/memory-proposals/"+propResp.Proposal.ID+"/resolve", tok, map[string]any{
		"decision": "accept",
	})
	if rResolve.Code != http.StatusOK {
		t.Fatalf("resolve proposal failed: %d %s", rResolve.Code, rResolve.Body.String())
	}
	var resolved domain.ResolveMemoryProposalResult
	_ = json.Unmarshal(rResolve.Body.Bytes(), &resolved)
	if resolved.Skill == nil || resolved.Skill.Name != "Release Checklist" {
		t.Fatalf("expected promoted skill, got %+v", resolved)
	}

	rPreview := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/bots/"+botID+"/context/preview", tok, map[string]any{
		"userMessage": "Prepare the release checklist",
	})
	if rPreview.Code != http.StatusOK {
		t.Fatalf("POST /context/preview failed: %d %s", rPreview.Code, rPreview.Body.String())
	}
	var prevResp struct {
		Context domain.AssembledBotContext `json:"context"`
	}
	_ = json.Unmarshal(rPreview.Body.Bytes(), &prevResp)
	if len(prevResp.Context.PrecedenceOrder) != 5 || len(prevResp.Context.BotMemories) != 1 || len(prevResp.Context.Skills) != 1 {
		t.Fatalf("unexpected assembled context: %+v", prevResp.Context)
	}
	memoryPath := botvisBasePath + "/bots/" + botID + "/memories/" + saved.Memory.ID
	rPatch := doJSONReq(t, h, http.MethodPatch, memoryPath, tok, map[string]any{"recallMode": "on_demand", "category": "preference"})
	if rPatch.Code != http.StatusOK || !hasLinks(rPatch.Body.String()) {
		t.Fatalf("PATCH memory failed: %s", rPatch.Body.String())
	}
	rPreview = doJSONReq(t, h, http.MethodPost, botvisBasePath+"/bots/"+botID+"/context/preview", tok, map[string]any{"userMessage": "Prepare the release checklist"})
	if err := json.Unmarshal(rPreview.Body.Bytes(), &prevResp); err != nil || len(prevResp.Context.BotMemories) != 0 {
		t.Fatalf("on-demand preference leaked into unrelated preview: %s", rPreview.Body.String())
	}
	rPreview = doJSONReq(t, h, http.MethodPost, botvisBasePath+"/bots/"+botID+"/context/preview", tok, map[string]any{"userMessage": "iOS"})
	if err := json.Unmarshal(rPreview.Body.Bytes(), &prevResp); err != nil || len(prevResp.Context.BotMemories) != 1 || prevResp.Context.BotMemories[0].ID != saved.Memory.ID {
		t.Fatalf("topic-only query missed memory: %s", rPreview.Body.String())
	}
	for _, invalid := range []string{"a//b", "a/..", "a/./b", "a\\b", "a/b/c/d/e", "a\nb", strings.Repeat("界", 49)} {
		badPatch := doJSONReq(t, h, http.MethodPatch, memoryPath, tok, map[string]any{"topics": []string{invalid}})
		if badPatch.Code != http.StatusBadRequest {
			t.Fatalf("invalid memory topic %q accepted: %s", invalid, badPatch.Body.String())
		}
	}
	for _, invalid := range []map[string]any{
		{"topics": nil}, {"linkedEntityIds": nil}, {"topics": strings.Fields(strings.Repeat("a ", 13))},
	} {
		if badPatch := doJSONReq(t, h, http.MethodPatch, memoryPath, tok, invalid); badPatch.Code != http.StatusBadRequest {
			t.Fatalf("invalid memory links accepted: %s", badPatch.Body.String())
		}
	}
	for _, invalid := range []any{"unknown", nil} {
		badPatch := doJSONReq(t, h, http.MethodPatch, memoryPath, tok, map[string]any{"recallMode": invalid})
		if badPatch.Code != http.StatusBadRequest {
			t.Fatalf("invalid recall mode accepted: %s", badPatch.Body.String())
		}
	}

	// 4. Bot-owned schedule creation & trigger.
	rSched := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/bots/"+botID+"/schedules", tok, map[string]any{
		"name":             "Weekly Release Digest",
		"promptTemplate":   "Summarize release readiness",
		"cron":             "0 9 * * 1",
		"projectScopeMode": "inherit_bot",
	})
	if rSched.Code != http.StatusCreated {
		t.Fatalf("POST /bots/{id}/schedules failed: %d %s", rSched.Code, rSched.Body.String())
	}
	var schedResp struct {
		Schedule domain.Schedule `json:"schedule"`
	}
	_ = json.Unmarshal(rSched.Body.Bytes(), &schedResp)

	rTrig := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/schedules/"+schedResp.Schedule.ID+"/trigger", tok, map[string]any{})
	if rTrig.Code != http.StatusOK {
		t.Fatalf("POST /schedules/{id}/trigger failed: %d %s", rTrig.Code, rTrig.Body.String())
	}

	// 5. Secret Vault CRUD + encrypted export + .env import (no plaintext leaked).
	const secretVal = "sk-live-super-secret-value-99887766"
	rSec := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/secrets", tok, map[string]any{
		"key":   "RELEASE_TOKEN",
		"label": "Release API Token",
		"value": secretVal,
		"kind":  "token",
		"scope": "global",
	})
	if rSec.Code != http.StatusCreated {
		t.Fatalf("POST /secrets failed: %d %s", rSec.Code, rSec.Body.String())
	}
	if strings.Contains(rSec.Body.String(), secretVal) {
		t.Fatalf("plaintext secret leaked in POST /secrets response!")
	}

	rVaultExp := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/secrets/export", tok, map[string]any{
		"passphrase": "transfer-passphrase-2026",
	})
	if rVaultExp.Code != http.StatusOK || strings.Contains(rVaultExp.Body.String(), secretVal) {
		t.Fatalf("POST /secrets/export failed or leaked plaintext: %d", rVaultExp.Code)
	}

	rEnvPrev := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/secrets/import/preview", tok, map[string]any{
		"format":  "dotenv",
		"payload": "RELEASE_TOKEN=newval\nFRESH_KEY=freshval\n",
	})
	if rEnvPrev.Code != http.StatusOK {
		t.Fatalf("POST /secrets/import/preview failed: %d %s", rEnvPrev.Code, rEnvPrev.Body.String())
	}
	var envPrevResp struct {
		Preview domain.VaultImportPreview `json:"preview"`
	}
	_ = json.Unmarshal(rEnvPrev.Body.Bytes(), &envPrevResp)
	if envPrevResp.Preview.Total != 2 || envPrevResp.Preview.ConflictCount != 1 || envPrevResp.Preview.NewCount != 1 {
		t.Fatalf("unexpected dotenv preview: %+v", envPrevResp.Preview)
	}

	// 6. Cross-device migration bundle export (zero plaintext secrets) & import into fresh machine.
	rMigExp := doJSONReq(t, h, http.MethodPost, botvisBasePath+"/migration/export", tok, map[string]any{})
	if rMigExp.Code != http.StatusOK {
		t.Fatalf("POST /migration/export failed: %d %s", rMigExp.Code, rMigExp.Body.String())
	}
	if strings.Contains(rMigExp.Body.String(), secretVal) {
		t.Fatalf("plaintext secret leaked in migration bundle!")
	}
	var migExpResp domain.ExportMigrationResult
	if err := json.Unmarshal(rMigExp.Body.Bytes(), &migExpResp); err != nil {
		t.Fatalf("decode migration export: %v", err)
	}
	if !migExpResp.Bundle.ExcludedPlaintextSecrets || len(migExpResp.Bundle.Bots) != 1 || len(migExpResp.Bundle.Skills) != 1 || len(migExpResp.Bundle.SecretRefs) != 1 {
		t.Fatalf("unexpected migration bundle contents: %+v", migExpResp.Bundle)
	}

	// Import into a brand-new machine gateway instance.
	srv2, st2, tok2 := newRealTestGateway(t)
	rMigImp := doJSONReq(t, srv2.Handler(), http.MethodPost, botvisBasePath+"/migration/import", tok2, map[string]any{
		"bundle":        migExpResp.Bundle,
		"validatePaths": true,
	})
	if rMigImp.Code != http.StatusOK {
		t.Fatalf("POST /migration/import failed: %d %s", rMigImp.Code, rMigImp.Body.String())
	}
	var migImpResp struct {
		Report domain.MigrationImportReport `json:"report"`
	}
	_ = json.Unmarshal(rMigImp.Body.Bytes(), &migImpResp)
	if migImpResp.Report.BotsImported != 1 || migImpResp.Report.SkillsImported != 1 || migImpResp.Report.MemoriesImported != 2 || migImpResp.Report.SchedulesImported != 1 {
		t.Fatalf("unexpected migration import report: %+v", migImpResp.Report)
	}
	restored := doJSONReq(t, srv2.Handler(), http.MethodGet, botvisBasePath+"/bots/"+botID+"/memories", tok2, nil)
	if restored.Code != http.StatusOK || !hasLinks(restored.Body.String()) || !strings.Contains(restored.Body.String(), `"recallMode":"on_demand"`) || !strings.Contains(restored.Body.String(), `"recallMode":"auto"`) {
		t.Fatalf("migration lost memory recall settings: %s", restored.Body.String())
	}
	if len(migImpResp.Report.MissingSecretRefs) != 1 {
		t.Fatalf("expected 1 missingSecretRef before vault import, got %+v", migImpResp.Report.MissingSecretRefs)
	}
	project := doJSONReq(t, srv2.Handler(), http.MethodPost, botvisBasePath+"/bots/"+botID+"/memories", tok2, map[string]any{
		"scope": "project", "projectId": "project-web", "content": "Website",
		"topics": []string{"发布/iOS"}, "linkedEntityIds": []string{"ent-store"},
	})
	if project.Code != http.StatusCreated {
		t.Fatal(project.Body.String())
	}
	deleted := doJSONReq(t, srv2.Handler(), http.MethodDelete, botvisBasePath+"/bots/"+botID, tok2, nil)
	if deleted.Code != http.StatusOK {
		t.Fatal(deleted.Body.String())
	}
	var stale int
	if err := st2.DB().QueryRowContext(t.Context(), `SELECT
		(SELECT count(*) FROM bot_memories WHERE bot_id = ? AND scope = 'bot') +
		(SELECT count(*) FROM memory_topic_links WHERE memory_id = ?) +
		(SELECT count(*) FROM memory_entity_links WHERE memory_id = ?)`, botID, saved.Memory.ID, saved.Memory.ID).Scan(&stale); err != nil || stale != 0 {
		t.Fatalf("deleted bot retained private memory or links: %d err=%v", stale, err)
	}
	shared := doJSONReq(t, srv2.Handler(), http.MethodGet, botvisBasePath+"/memories?scope=project&projectId=project-web", tok2, nil)
	if shared.Code != http.StatusOK || !hasLinks(shared.Body.String()) {
		t.Fatalf("deleting a bot removed project links: %s", shared.Body.String())
	}
}
