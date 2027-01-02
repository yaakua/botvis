package router

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/discovery"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
	"github.com/yaakua/botvis/apps/desktop-wails/internal/store"
)

type routerTestEnv struct {
	st   *store.Store
	disc *discovery.Service
	svc  *Service
	root string
}

func setupRouterTestEnv(t *testing.T) routerTestEnv {
	t.Helper()
	tmp := t.TempDir()
	st, err := store.Open(context.Background(), store.Options{
		DBPath:       filepath.Join(tmp, "botvis-control-plane.db"),
		ArtifactsDir: filepath.Join(tmp, "artifacts"),
	})
	if err != nil {
		t.Fatalf("open test store: %v", err)
	}
	t.Cleanup(func() {
		_ = st.Close()
	})

	disc := discovery.NewService(st, "local-test")
	svc := NewService(st, disc)
	return routerTestEnv{
		st:   st,
		disc: disc,
		svc:  svc,
		root: filepath.Join(tmp, "workspace"),
	}
}

func seedTestProject(t *testing.T, env routerTestEnv, p domain.ProjectInstance) domain.ProjectInstance {
	t.Helper()
	ctx := context.Background()
	if err := os.MkdirAll(p.RealPath, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", p.RealPath, err)
	}
	// Ensure root group exists if needed.
	groups, err := env.disc.ListRootGroups(ctx)
	if err != nil {
		t.Fatalf("ListRootGroups: %v", err)
	}
	if len(groups) == 0 {
		if err := os.MkdirAll(env.root, 0o755); err != nil {
			t.Fatalf("mkdir root: %v", err)
		}
		g, err := env.disc.CreateRootGroup(ctx, domain.CreateRootGroupInput{Name: "ws", Path: env.root})
		if err != nil {
			t.Fatalf("CreateRootGroup: %v", err)
		}
		groups = []domain.ProjectRootGroup{g}
	}
	if p.RootGroupID == "" {
		p.RootGroupID = groups[0].ID
	}
	if p.HostID == "" {
		p.HostID = "local-test"
	}
	if p.StableKey == "" {
		p.StableKey = p.HostID + "::" + p.RealPath + "::"
	}
	if p.Status == "" {
		p.Status = "active"
	}
	if p.HealthStatus == "" {
		p.HealthStatus = "unknown"
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = env.st.DB().ExecContext(
		ctx,
		`INSERT INTO projects (
			id, root_group_id, host_id, stable_key, name, real_path, workspace_root,
			remote_url, default_branch, scan_fingerprint, kind, derived_tags, user_tags,
			aliases, status, health_status, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'fp', ?, ?, ?, ?, ?, ?, ?, ?)`,
		p.ID, p.RootGroupID, p.HostID, p.StableKey, p.Name, p.RealPath, p.WorkspaceRoot,
		p.RemoteURL, p.DefaultBranch, p.Kind,
		mustMarshalStrings(p.DerivedTags), mustMarshalStrings(p.UserTags), mustMarshalStrings(p.Aliases),
		p.Status, p.HealthStatus, now, now,
	)
	if err != nil {
		t.Fatalf("insert test project %s: %v", p.ID, err)
	}
	return p
}

func TestBotsRosterAndActivity(t *testing.T) {
	ctx := context.Background()
	env := setupRouterTestEnv(t)

	// Fresh state seeds 1 single editable/deletable personal Bot ("bot-default") instead of the old 7-bot hierarchy.
	bots, err := env.svc.ListBots(ctx)
	if err != nil || len(bots) != 1 || bots[0].ID != "bot-default" || bots[0].Name != "Botvis" {
		t.Fatalf("expected 1 default personal bot (bot-default), got %+v err=%v", bots, err)
	}
	if len(env.svc.ListBotTemplates(ctx)) == 0 {
		t.Fatalf("expected optional starter bot templates")
	}
	// Deleting bot-default and re-running SeedDefaults must not resurrect it.
	if err := env.svc.DeleteBot(ctx, "bot-default"); err != nil {
		t.Fatalf("DeleteBot(bot-default) failed: %v", err)
	}
	if err := env.st.SeedDefaults(ctx); err != nil {
		t.Fatalf("SeedDefaults after delete failed: %v", err)
	}
	botsAfterDelete, err := env.svc.ListBots(ctx)
	if err != nil || len(botsAfterDelete) != 0 {
		t.Fatalf("expected 0 bots after deleting bot-default and re-seeding, got %d err=%v", len(botsAfterDelete), err)
	}

	// CreateBot + UpdateBot + DeleteBot + ResolveBotProjects CRUD
	uiSurfaceSpec := json.RawMessage(`{"defaultView":"split","kind":"embedded_app","embeddedAppSlug":"social-publisher-studio","allowViewSwitch":true}`)
	webBot, err := env.svc.CreateBot(ctx, domain.CreateBotInput{
		ID:              "bot-web",
		Name:            "WebBot",
		Description:     "Manages web projects",
		Instructions:    "Check web health and UI",
		DefaultProvider: "claude",
		DefaultModel:    "claude-sonnet-4-5",
		PermissionMode:  "workspace_write",
		ProjectScope:    &domain.BotProjectScope{Mode: "filter", Tags: []string{"web"}},
		UISurface:       uiSurfaceSpec,
	})
	if err != nil || webBot.ID != "bot-web" {
		t.Fatalf("CreateBot failed: %+v err=%v", webBot, err)
	}
	if string(webBot.UISurface) != string(uiSurfaceSpec) {
		t.Fatalf("expected CreateBot to persist uiSurface, got %q", string(webBot.UISurface))
	}
	rosterCheck, err := env.svc.ListBotRoster(ctx)
	if err != nil || len(rosterCheck) != 1 || string(rosterCheck[0].UISurface) != string(uiSurfaceSpec) {
		t.Fatalf("expected ListBotRoster to return uiSurface, got %+v err=%v", rosterCheck, err)
	}

	initialIntro := "Cached intro before responsibility update"
	withProfile, err := env.svc.UpdateBot(ctx, "bot-web", domain.UpdateBotInput{
		ChatIntro: &initialIntro,
		StarterPrompts: []domain.BotStarterPrompt{
			{Label: "Check", Prompt: "Check status"},
			{Label: "Audit", Prompt: "Audit issues"},
		},
	})
	if err != nil || withProfile.ChatIntro == nil || *withProfile.ChatIntro != initialIntro {
		t.Fatalf("UpdateBot profile set failed: %+v err=%v", withProfile, err)
	}

	// Non-responsibility update preserves cached chat profile
	enabledTrue := true
	preserved, err := env.svc.UpdateBot(ctx, "bot-web", domain.UpdateBotInput{Enabled: &enabledTrue})
	if err != nil || preserved.ChatIntro == nil || *preserved.ChatIntro != initialIntro || len(preserved.StarterPrompts) != 2 {
		t.Fatalf("expected non-responsibility UpdateBot to preserve chat profile, got %+v err=%v", preserved, err)
	}

	newDesc := "Updated web portfolio bot"
	updatedWeb, err := env.svc.UpdateBot(ctx, "bot-web", domain.UpdateBotInput{Description: &newDesc})
	if err != nil || updatedWeb.Description != newDesc {
		t.Fatalf("UpdateBot failed: %+v err=%v", updatedWeb, err)
	}
	if updatedWeb.ChatIntro != nil || len(updatedWeb.StarterPrompts) != 0 {
		t.Fatalf("expected responsibility UpdateBot to clear stale chat profile, got intro=%v prompts=%+v", updatedWeb.ChatIntro, updatedWeb.StarterPrompts)
	}

	// Renaming a Bot updates default conversations whose title matched the old Bot name
	// while preserving custom conversation titles.
	nowISO := time.Now().UTC().Format(time.RFC3339)
	if _, err := env.st.DB().ExecContext(ctx,
		`INSERT INTO conversations (id, bot_id, title, scope, created_at, updated_at) VALUES (?, ?, ?, 'bot', ?, ?), (?, ?, ?, 'bot', ?, ?)`,
		"conv-web-default", "bot-web", "WebBot", nowISO, nowISO,
		"conv-web-custom", "bot-web", "Custom Title", nowISO, nowISO,
	); err != nil {
		t.Fatalf("seed conversations: %v", err)
	}
	renamedWebName := "WebFleetBot"
	if _, err := env.svc.UpdateBot(ctx, "bot-web", domain.UpdateBotInput{Name: &renamedWebName}); err != nil {
		t.Fatalf("rename UpdateBot failed: %v", err)
	}
	var defaultConvTitle, customConvTitle string
	if err := env.st.DB().QueryRowContext(ctx, `SELECT title FROM conversations WHERE id = 'conv-web-default'`).Scan(&defaultConvTitle); err != nil {
		t.Fatalf("query default conv title: %v", err)
	}
	if err := env.st.DB().QueryRowContext(ctx, `SELECT title FROM conversations WHERE id = 'conv-web-custom'`).Scan(&customConvTitle); err != nil {
		t.Fatalf("query custom conv title: %v", err)
	}
	if defaultConvTitle != "WebFleetBot" || customConvTitle != "Custom Title" {
		t.Fatalf("expected default conv renamed to WebFleetBot and custom preserved, got default=%q custom=%q", defaultConvTitle, customConvTitle)
	}
	origWebName := "WebBot"
	if _, err := env.svc.UpdateBot(ctx, "bot-web", domain.UpdateBotInput{Name: &origWebName}); err != nil {
		t.Fatalf("restore bot name: %v", err)
	}

	saved, err := env.svc.SaveBot(ctx, domain.BotProfile{
		ID:           "bot-custom",
		Name:         "CustomBot",
		Role:         "worker",
		Enabled:      true,
		Tags:         []string{"go", "sql"},
		Capabilities: []string{"read", "write"},
		CreatedAt:    "2099-01-01T00:00:00Z",
	})
	if err != nil || saved.ID != "bot-custom" {
		t.Fatalf("SaveBot failed: %+v err=%v", saved, err)
	}
	orderedBots, err := env.svc.ListBots(ctx)
	if err != nil || len(orderedBots) != 2 || orderedBots[0].ID != "bot-custom" || orderedBots[1].ID != "bot-web" {
		t.Fatalf("expected ListBots to order newest bot first, got %+v err=%v", orderedBots, err)
	}
	if err := env.svc.DeleteBot(ctx, "bot-custom"); err != nil {
		t.Fatalf("DeleteBot failed: %v", err)
	}
	if gone, err := env.svc.GetBot(ctx, "bot-custom"); err != nil || gone != nil {
		t.Fatalf("expected bot-custom to be deleted, got %+v err=%v", gone, err)
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	// Task 1: unread, needsAction, running run, pending approval
	if _, err := env.st.DB().ExecContext(ctx, `INSERT INTO tasks (id, title, description, scope, assigned_bot_id, source, status, needs_action, priority, metadata, created_at, updated_at) VALUES ('t1', 'Fix UI', '', 'global', 'bot-web', 'chat', 'needs_user', 1, 'normal', '{}', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	// Task 2: read, not needsAction, completed run
	if _, err := env.st.DB().ExecContext(ctx, `INSERT INTO tasks (id, title, description, scope, assigned_bot_id, source, status, needs_action, priority, metadata, created_at, updated_at) VALUES ('t2', 'Build CSS', '', 'global', 'bot-web', 'chat', 'done', 0, 'normal', '{}', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := env.st.DB().ExecContext(ctx, `INSERT INTO read_receipts (task_id, user_id, read_at) VALUES ('t2', 'local-user', ?)`, now); err != nil {
		t.Fatal(err)
	}
	if _, err := env.st.DB().ExecContext(ctx, `INSERT INTO approvals (id, task_id, bot_id, actor, action, risk_level, status, summary, request_payload, created_at, updated_at) VALUES ('apr1', 't1', 'bot-web', 'bot-web', 'deploy', 'high', 'pending', 'Deploy', '{}', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	earlier := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339Nano)
	if _, err := env.st.DB().ExecContext(ctx, `INSERT INTO runs (id, task_id, provider, account_id, model, status, created_at, updated_at) VALUES ('r-old', 't2', 'claude', 'acct-claude-primary', 'claude-sonnet-4-5', 'completed', ?, ?)`, earlier, earlier); err != nil {
		t.Fatal(err)
	}
	if _, err := env.st.DB().ExecContext(ctx, `INSERT INTO runs (id, task_id, provider, account_id, model, status, created_at, updated_at) VALUES ('r-live', 't1', 'claude', 'acct-claude-primary', 'claude-sonnet-4-5', 'running', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}

	roster, err := env.svc.ListBotRoster(ctx)
	if err != nil {
		t.Fatalf("ListBotRoster: %v", err)
	}
	var webRoster *domain.BotRosterItem
	for i := range roster {
		if roster[i].ID == "bot-web" {
			webRoster = &roster[i]
			break
		}
	}
	if webRoster == nil {
		t.Fatalf("bot-web not in roster")
	}
	if webRoster.Unread != 1 || webRoster.NeedsAction != 1 || webRoster.Approvals != 1 || webRoster.Running != 1 {
		t.Fatalf("unexpected bot-web roster counts: %+v", webRoster)
	}
	if webRoster.LastRunStatus == nil || *webRoster.LastRunStatus != "running" {
		t.Fatalf("expected lastRunStatus=running, got %v", webRoster.LastRunStatus)
	}

	act, err := env.svc.GetBotActivity(ctx, "bot-web")
	if err != nil {
		t.Fatalf("GetBotActivity: %v", err)
	}
	if len(act.Tasks) != 2 || len(act.Runs) != 2 || len(act.Approvals) != 1 {
		t.Fatalf("unexpected GetBotActivity: %+v", act)
	}

	if _, err := env.svc.GetBotActivity(ctx, "missing-bot"); err == nil {
		t.Fatalf("expected NotFoundError for missing bot")
	} else {
		var nf *domain.NotFoundError
		if !errors.As(err, &nf) {
			t.Fatalf("expected NotFoundError, got %T: %v", err, err)
		}
	}
}

func TestDeleteSyncedBotRecordsDeletion(t *testing.T) {
	ctx := context.Background()
	env := setupRouterTestEnv(t)
	for _, tc := range []struct {
		id   string
		tags []string
		want bool
	}{
		{"synced", []string{"other", "source:tasks-bot"}, true},
		{"manual", []string{"other"}, false},
	} {
		if _, err := env.svc.SaveBot(ctx, domain.BotProfile{ID: tc.id, Name: "Ops", Tags: tc.tags}); err != nil {
			t.Fatal(err)
		}
		if err := env.svc.DeleteBot(ctx, tc.id); err != nil {
			t.Fatal(err)
		}
		_, found, err := env.st.GetMeta(ctx, "botvis:deleted-tasks-bot:"+tc.id)
		if err != nil || found != tc.want {
			t.Fatalf("deletion marker for %s: found=%v err=%v", tc.id, found, err)
		}
	}
}

func TestPlanRouteMentionsScoringAndHierarchy(t *testing.T) {
	ctx := context.Background()
	env := setupRouterTestEnv(t)

	if _, err := env.svc.CreateBot(ctx, domain.CreateBotInput{
		ID:              "bot-release",
		Name:            "ReleaseBot",
		Role:            "domain",
		DefaultProvider: "codex",
		DefaultModel:    "gpt-5.3-codex",
		PermissionMode:  "approval_required",
		ProjectScope:    &domain.BotProjectScope{Mode: "all"},
	}); err != nil {
		t.Fatal(err)
	}

	remoteAPI := "https://github.com/botvis/youidian-api.git"
	remoteWebA := "https://github.com/botvis/plotlyzer.git"
	remoteWebB := "https://github.com/botvis/texelgrove.git"
	remoteInfra := "git@github.com:botvis/k8s-fleet.git"

	apiProj := seedTestProject(t, env, domain.ProjectInstance{
		ID:            "youidian-api",
		Name:          "youidian-api",
		RealPath:      filepath.Join(env.root, "youidian-api"),
		WorkspaceRoot: filepath.Join(env.root, "youidian-api"),
		RemoteURL:     &remoteAPI,
		Kind:          "backend",
		DerivedTags:   []string{"web", "deployable"},
		Aliases:       []string{"api"},
	})
	webA := seedTestProject(t, env, domain.ProjectInstance{
		ID:            "plotlyzer",
		Name:          "plotlyzer",
		RealPath:      filepath.Join(env.root, "apps", "web-fe"),
		WorkspaceRoot: filepath.Join(env.root, "apps", "web-fe"),
		RemoteURL:     &remoteWebA,
		Kind:          "web",
		DerivedTags:   []string{"web", "nextjs"},
		UserTags:      []string{"prod-site"},
		Aliases:       []string{"chart-app", "plotlyzer.com"},
	})
	webB := seedTestProject(t, env, domain.ProjectInstance{
		ID:            "texelgrove",
		Name:          "texelgrove",
		RealPath:      filepath.Join(env.root, "sites", "astro-portal"),
		WorkspaceRoot: filepath.Join(env.root, "sites", "astro-portal"),
		RemoteURL:     &remoteWebB,
		Kind:          "web",
		DerivedTags:   []string{"web", "astro"},
		UserTags:      []string{"prod-site"},
		Aliases:       []string{"materials"},
	})
	infraProj := seedTestProject(t, env, domain.ProjectInstance{
		ID:            "k8s-fleet",
		Name:          "k8s-fleet",
		RealPath:      filepath.Join(env.root, "infra", "k8s-fleet"),
		WorkspaceRoot: filepath.Join(env.root, "infra", "k8s-fleet"),
		RemoteURL:     &remoteInfra,
		Kind:          "infra",
		DerivedTags:   []string{"infra", "kubernetes", "deployable"},
		Aliases:       []string{"cluster"},
	})

	// 1. Explicit @Bot and @Project mention
	planDirect, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text: "@ReleaseBot @youidian-api fix health check",
	})
	if err != nil {
		t.Fatalf("PlanRoute direct: %v", err)
	}
	if planDirect.Status != "ready" || planDirect.Bot == nil || planDirect.Bot.ID != "bot-release" || planDirect.Project == nil || planDirect.Project.ID != apiProj.ID {
		t.Fatalf("unexpected direct plan: %+v", planDirect)
	}
	if planDirect.ExplicitMentions == nil || planDirect.ExplicitMentions.Bot == nil || *planDirect.ExplicitMentions.Bot != "ReleaseBot" || planDirect.ExplicitMentions.Project == nil || *planDirect.ExplicitMentions.Project != "youidian-api" {
		t.Fatalf("unexpected explicitMentions: %+v", planDirect.ExplicitMentions)
	}

	// 2. Explicit filesystem path and Git/domain URL override conversation scope
	planPath, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text:              "inspect " + webA.RealPath + " build logs",
		CurrentProjectID:  &apiProj.ID,
		ConversationScope: "project",
	})
	if err != nil || planPath.Status != "ready" || planPath.Project == nil || planPath.Project.ID != webA.ID {
		t.Fatalf("expected explicit path to win, got %+v err=%v", planPath, err)
	}

	planRemote, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text: "check deployment for https://github.com/botvis/k8s-fleet/issues/12",
	})
	if err != nil || planRemote.Status != "ready" || planRemote.Project == nil || planRemote.Project.ID != infraProj.ID {
		t.Fatalf("expected remote URL match k8s-fleet, got %+v err=%v", planRemote, err)
	}

	planDomain, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text: "check SEO headers on https://plotlyzer.com/export",
	})
	if err != nil || planDomain.Status != "ready" || planDomain.Project == nil || planDomain.Project.ID != webA.ID {
		t.Fatalf("expected domain URL match plotlyzer, got %+v err=%v", planDomain, err)
	}

	// 3. Exact alias > tag > relative path > keyword weighting check
	planAlias, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text: "fix rendering in materials vs apps/web-fe",
	})
	if err != nil || planAlias.Status != "ready" || planAlias.Project == nil || planAlias.Project.ID != webB.ID {
		t.Fatalf("expected exact alias 'materials' (62) to beat relative path 'apps/web-fe' (12), got %+v err=%v", planAlias, err)
	}

	planTagVsPath := BuildRoutePlan(
		domain.RouteInput{Text: "update nextjs feature in org/client-b"},
		[]domain.ProjectInstance{
			{ID: "p-tag", Name: "svc-a", RealPath: "/tmp/org/svc-a", Status: "active", Kind: "web", DerivedTags: []string{"nextjs"}},
			{ID: "p-path", Name: "svc-b", RealPath: "/tmp/org/client-b", Status: "active", Kind: "backend"},
		},
		nil,
		PlanOptions{},
	)
	if len(planTagVsPath.Candidates) < 2 || planTagVsPath.Candidates[0].Project.ID != "p-tag" || planTagVsPath.Candidates[0].Score <= planTagVsPath.Candidates[1].Score {
		t.Fatalf("expected tag 'nextjs' (+16) to beat relative path 'org/client-b' (+12), got %+v", planTagVsPath.Candidates)
	}

	planRelVsKw := BuildRoutePlan(
		domain.RouteInput{Text: "check sites/astro-portal billing"},
		[]domain.ProjectInstance{
			{ID: "p-kw", Name: "billing-worker", RealPath: "/tmp/billing-worker", Status: "active", Kind: "backend"},
			{ID: "p-path", Name: "alpha", RealPath: "/tmp/sites/astro-portal", Status: "active", Kind: "web"},
		},
		nil,
		PlanOptions{},
	)
	if len(planRelVsKw.Candidates) < 2 || planRelVsKw.Candidates[0].Project.ID != "p-path" || planRelVsKw.Candidates[0].Score <= planRelVsKw.Candidates[1].Score {
		t.Fatalf("expected relative path (+12) > keyword (+8), got %+v", planRelVsKw.Candidates)
	}
}

func TestPlanRouteAmbiguityLowConfidenceAndPortfolio(t *testing.T) {
	ctx := context.Background()
	env := setupRouterTestEnv(t)

	// Two projects sharing the same alias -> ambiguous -> needs_confirmation!
	seedTestProject(t, env, domain.ProjectInstance{
		ID:          "portal-v1",
		Name:        "portal-v1",
		RealPath:    filepath.Join(env.root, "portal-v1"),
		Kind:        "web",
		DerivedTags: []string{"web", "nextjs"},
		Aliases:     []string{"portal"},
	})
	seedTestProject(t, env, domain.ProjectInstance{
		ID:          "portal-v2",
		Name:        "portal-v2",
		RealPath:    filepath.Join(env.root, "portal-v2"),
		Kind:        "web",
		DerivedTags: []string{"web", "vite"},
		Aliases:     []string{"portal"},
	})
	seedTestProject(t, env, domain.ProjectInstance{
		ID:          "infra-core",
		Name:        "infra-core",
		RealPath:    filepath.Join(env.root, "infra-core"),
		Kind:        "infra",
		DerivedTags: []string{"infra", "terraform"},
	})

	ambig, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text: "fix login bug in portal",
	})
	if err != nil {
		t.Fatalf("PlanRoute ambiguous: %v", err)
	}
	if ambig.Status != "needs_confirmation" || ambig.RequiresConfirmation == nil || !*ambig.RequiresConfirmation || ambig.Project != nil {
		t.Fatalf("expected ambiguous match to require confirmation, got %+v", ambig)
	}
	if len(ambig.Candidates) < 2 {
		t.Fatalf("expected candidate list on ambiguity, got %+v", ambig.Candidates)
	}

	// Low confidence generic prompt -> needs_confirmation
	lowConf, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text: "please check the homepage layout",
	})
	if err != nil {
		t.Fatalf("PlanRoute lowConf: %v", err)
	}
	if lowConf.Status != "needs_confirmation" || lowConf.RequiresConfirmation == nil || !*lowConf.RequiresConfirmation {
		t.Fatalf("expected needs_confirmation on low-confidence request, got %+v", lowConf)
	}

	// Multi-project portfolio planning
	portfolio, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text: "check all web projects for broken links",
	})
	if err != nil {
		t.Fatalf("PlanRoute portfolio: %v", err)
	}
	if portfolio.Status != "ready" || portfolio.TaskScope != "portfolio" || portfolio.Project != nil || len(portfolio.TargetProjects) != 2 {
		t.Fatalf("unexpected portfolio plan: %+v", portfolio)
	}

	// Chinese + English portfolio tags
	zhPortfolio, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text: "检查所有网站的 Next.js 部署回归测试",
	})
	if err != nil {
		t.Fatalf("PlanRoute zh portfolio: %v", err)
	}
	if zhPortfolio.TaskScope != "portfolio" || zhPortfolio.IntentKind != "portfolio_fanout" || len(zhPortfolio.InferredTags) < 4 {
		t.Fatalf("expected inferredTags and portfolio scope, got %+v", zhPortfolio)
	}

	// Unbound Bot chat (no project binding forced) + BotProjectScope filtering
	opsBot, err := env.svc.CreateBot(ctx, domain.CreateBotInput{
		ID:              "bot-ops",
		Name:            "OpsAgent",
		Instructions:    "Manage web sites",
		DefaultProvider: "claude",
		DefaultModel:    "claude-sonnet-4-5",
		ProjectScope:    &domain.BotProjectScope{Mode: "filter", Tags: []string{"web"}},
	})
	if err != nil {
		t.Fatal(err)
	}

	managed, err := env.svc.ResolveBotProjects(ctx, opsBot.ID)
	if err != nil || len(managed.Projects) != 2 {
		t.Fatalf("expected OpsAgent to manage 2 web projects, got %+v err=%v", managed, err)
	}

	chatPlan, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text:              "你好，我们先聊聊统一编码规范，记住以后默认使用 pnpm",
		CurrentBotID:      &opsBot.ID,
		ConversationScope: "bot",
	})
	if err != nil {
		t.Fatalf("PlanRoute unbound chat: %v", err)
	}
	if chatPlan.Status != "ready" || chatPlan.IntentKind != "bot_chat" || chatPlan.TaskScope != "bot" {
		t.Fatalf("expected ready bot_chat plan without project picker, got %+v", chatPlan)
	}
	if chatPlan.RequiresConfirmation == nil || *chatPlan.RequiresConfirmation {
		t.Fatalf("expected requiresConfirmation=false for unbound bot chat")
	}

	mentionedChatPlan, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text:              "@portal-v1 帮我判断这个网站能不能提交 AdSense",
		CurrentBotID:      &opsBot.ID,
		ConversationScope: "bot",
	})
	if err != nil {
		t.Fatalf("PlanRoute bot chat with @project mention: %v", err)
	}
	if mentionedChatPlan.Status != "ready" || mentionedChatPlan.IntentKind != "bot_chat" || mentionedChatPlan.Project != nil {
		t.Fatalf("expected bot_chat with nil bound project when @mentioning in bot conversation, got %+v", mentionedChatPlan)
	}
	if len(mentionedChatPlan.TargetProjects) != 1 || mentionedChatPlan.TargetProjects[0].ID != "portal-v1" {
		t.Fatalf("expected referenced project portal-v1 in TargetProjects, got %+v", mentionedChatPlan.TargetProjects)
	}

	fanoutPlan, err := env.svc.PlanRoute(ctx, domain.RouteInput{
		Text:         "检查我管辖的所有项目健康状态",
		CurrentBotID: &opsBot.ID,
	})
	if err != nil {
		t.Fatalf("PlanRoute bot-scoped fanout: %v", err)
	}
	if fanoutPlan.Status != "ready" || fanoutPlan.IntentKind != "portfolio_fanout" || len(fanoutPlan.TargetProjects) != 2 {
		t.Fatalf("expected bot-scoped fanout over 2 web projects (excluding infra-core), got %+v", fanoutPlan)
	}
	if fanoutPlan.ExecutorSpec == nil || fanoutPlan.ExecutorSpec.Provider != "claude" {
		t.Fatalf("expected DynamicExecutorSpec derived from bot, got %+v", fanoutPlan.ExecutorSpec)
	}
}

func TestRouteTaskUpdatesTaskLinksAndEmitsEvent(t *testing.T) {
	ctx := context.Background()
	env := setupRouterTestEnv(t)

	proj := seedTestProject(t, env, domain.ProjectInstance{
		ID:          "web-alpha",
		Name:        "web-alpha",
		RealPath:    filepath.Join(env.root, "web-alpha"),
		Kind:        "web",
		DerivedTags: []string{"web", "nextjs"},
	})

	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := env.st.DB().ExecContext(
		ctx,
		`INSERT INTO tasks (id, title, description, scope, primary_project_id, assigned_bot_id, source, status, needs_action, priority, metadata, created_at, updated_at)
		 VALUES ('task-route-1', 'Confirm target project', 'check navbar', 'project', NULL, 'bot-supervisor', 'chat', 'needs_user', 1, 'normal', '{}', ?, ?)`,
		now,
		now,
	)
	if err != nil {
		t.Fatalf("insert needs_user task: %v", err)
	}

	botWeb := "bot-web"
	confirmed := true
	res, err := env.svc.RouteTask(ctx, "task-route-1", domain.RouteTaskInput{
		ProjectID: proj.ID,
		BotID:     &botWeb,
		Confirmed: &confirmed,
	})
	if err != nil {
		t.Fatalf("RouteTask failed: %v", err)
	}
	if res.Task.PrimaryProjectID == nil || *res.Task.PrimaryProjectID != proj.ID {
		t.Fatalf("expected primaryProjectId=%s, got %v", proj.ID, res.Task.PrimaryProjectID)
	}
	if res.Task.AssignedBotID == nil || *res.Task.AssignedBotID != botWeb {
		t.Fatalf("expected assignedBotId=%s, got %v", botWeb, res.Task.AssignedBotID)
	}
	if res.Task.Status != "queued" || res.Task.NeedsAction {
		t.Fatalf("expected status=queued and needsAction=false after confirm, got status=%q needsAction=%v", res.Task.Status, res.Task.NeedsAction)
	}
	if len(res.Task.LinkedProjectIds) != 1 || res.Task.LinkedProjectIds[0] != proj.ID {
		t.Fatalf("expected task_project_links to contain %s, got %v", proj.ID, res.Task.LinkedProjectIds)
	}
	if res.RoutePlan.Status != "ready" || res.RoutePlan.Project == nil || res.RoutePlan.Project.ID != proj.ID {
		t.Fatalf("unexpected RoutePlan in RouteTaskResult: %+v", res.RoutePlan)
	}

	// Verify DB task_project_links row.
	var linkRelation string
	if err := env.st.DB().QueryRowContext(
		ctx,
		`SELECT relation FROM task_project_links WHERE task_id = 'task-route-1' AND project_id = ?`,
		proj.ID,
	).Scan(&linkRelation); err != nil || linkRelation != "primary" {
		t.Fatalf("expected primary task_project_links row, got %q err=%v", linkRelation, err)
	}

	// Verify task.routed domain event emitted.
	events, err := env.st.Events().List(ctx, domain.EventFilter{AggregateID: "task-route-1"})
	if err != nil || len(events) == 0 || events[0].Type != "task.routed" {
		t.Fatalf("expected task.routed event, got %+v err=%v", events, err)
	}

	// Verify NotFoundError for missing task/project.
	if _, err := env.svc.RouteTask(ctx, "no-such-task", domain.RouteTaskInput{ProjectID: proj.ID}); err == nil {
		t.Fatalf("expected NotFoundError for missing task")
	}
	if _, err := env.svc.RouteTask(ctx, "task-route-1", domain.RouteTaskInput{ProjectID: "no-such-project"}); err == nil {
		t.Fatalf("expected NotFoundError for missing project")
	}
}

func TestMarkBotReadPersistsAcrossRestart(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "botvis-read-persist.sqlite")
	artifactsDir := filepath.Join(tmp, "artifacts")
	st1, err := store.Open(ctx, store.Options{DBPath: dbPath, ArtifactsDir: artifactsDir})
	if err != nil {
		t.Fatalf("store.Open 1: %v", err)
	}
	svc1 := NewService(st1, nil)

	bot, err := svc1.CreateBot(ctx, domain.CreateBotInput{Name: "Ops Bot"})
	if err != nil {
		t.Fatalf("CreateBot: %v", err)
	}

	// Seed baseline watermark first via initial roster call (simulates existing app startup).
	if _, err := svc1.ListBotRoster(ctx); err != nil {
		t.Fatalf("initial ListBotRoster: %v", err)
	}

	completedAt := time.Now().UTC().Add(time.Minute).Format(time.RFC3339Nano)
	if _, err := st1.DB().ExecContext(
		ctx,
		`INSERT INTO tasks (id, title, description, scope, assigned_bot_id, source, status, needs_action, priority, metadata, created_at, updated_at)
		 VALUES ('task-read-1', 'Deploy check', 'verify', 'bot', ?, 'chat', 'completed', 0, 'normal', '{}', ?, ?)`,
		bot.ID, completedAt, completedAt,
	); err != nil {
		t.Fatalf("insert task: %v", err)
	}
	if _, err := st1.DB().ExecContext(
		ctx,
		`INSERT INTO runs (id, task_id, provider, account_id, model, status, started_at, completed_at, created_at, updated_at)
		 VALUES ('run-read-1', 'task-read-1', 'codex', 'acc-1', 'gpt-5', 'completed', ?, ?, ?, ?)`,
		completedAt, completedAt, completedAt, completedAt,
	); err != nil {
		t.Fatalf("insert run: %v", err)
	}

	findBot := func(items []domain.BotRosterItem, id string) *domain.BotRosterItem {
		for i := range items {
			if items[i].ID == id {
				return &items[i]
			}
		}
		return nil
	}

	// New completion after baseline should be unread.
	roster1, err := svc1.ListBotRoster(ctx)
	if err != nil {
		t.Fatalf("ListBotRoster 1: %v", err)
	}
	entry1 := findBot(roster1, bot.ID)
	if entry1 == nil || !entry1.HasUnreadCompletion {
		t.Fatalf("expected initial HasUnreadCompletion=true for %s, got %+v", bot.ID, entry1)
	}

	// Mark read with an explicit timestamp after completion.
	readAt := time.Now().UTC().Add(2 * time.Minute).Format(time.RFC3339Nano)
	markRes, err := svc1.MarkBotRead(ctx, bot.ID, domain.MarkBotReadInput{ReadAt: &readAt})
	if err != nil {
		t.Fatalf("MarkBotRead: %v", err)
	}
	if markRes.HasUnreadCompletion || markRes.LastReadAt == nil || *markRes.LastReadAt != readAt {
		t.Fatalf("unexpected MarkBotRead result: %+v", markRes)
	}
	if err := st1.Close(); err != nil {
		t.Fatalf("close store 1: %v", err)
	}

	// Re-open the SQLite database to simulate an app restart and verify watermark persisted.
	st2, err := store.Open(ctx, store.Options{DBPath: dbPath, ArtifactsDir: artifactsDir})
	if err != nil {
		t.Fatalf("store.Open 2: %v", err)
	}
	defer st2.Close()
	svc2 := NewService(st2, nil)

	roster2, err := svc2.ListBotRoster(ctx)
	if err != nil {
		t.Fatalf("ListBotRoster 2: %v", err)
	}
	entry2 := findBot(roster2, bot.ID)
	if entry2 == nil {
		t.Fatalf("expected bot %s in roster after reopen", bot.ID)
	}
	if entry2.HasUnreadCompletion {
		t.Fatalf("expected HasUnreadCompletion=false after restart, got %+v", entry2)
	}
	if entry2.LastReadAt == nil || *entry2.LastReadAt != readAt {
		t.Fatalf("expected persisted LastReadAt=%q after restart, got %v", readAt, entry2.LastReadAt)
	}

	// Mark unread should also persist.
	unreadRes, err := svc2.MarkBotRead(ctx, bot.ID, domain.MarkBotReadInput{Unread: true})
	if err != nil {
		t.Fatalf("MarkBotRead unread: %v", err)
	}
	if !unreadRes.HasUnreadCompletion {
		t.Fatalf("expected HasUnreadCompletion=true after marking unread, got %+v", unreadRes)
	}
}

func TestBotSidebarPreferencesPersistAndNormalize(t *testing.T) {
	env := setupRouterTestEnv(t)
	ctx := context.Background()

	initial, err := env.svc.GetBotSidebarPreferences(ctx)
	if err != nil {
		t.Fatalf("GetBotSidebarPreferences initial: %v", err)
	}
	if initial.UpdatedAt != nil || len(initial.PinnedBotIDs) != 1 || initial.PinnedBotIDs[0] != "bot-default" {
		t.Fatalf("unexpected initial preferences: %+v", initial)
	}

	parent := "g1"
	grandparent := "g2"
	pinned := []string{"bot-a", "bot-default", "bot-a"}
	layout := domain.BotSidebarLayout{
		Groups: []domain.BotSidebarGroup{
			{ID: "g1", Name: "Work", ParentID: nil, Collapsed: false},
			{ID: "g2", Name: "Mobile", ParentID: &parent, Collapsed: true},
			{ID: "g3", Name: "TooDeep", ParentID: &grandparent, Collapsed: false},
		},
		BotGroupByID: map[string]string{
			"bot-x": "g2",
			"bot-y": "g3",
		},
		BotOrder: []string{"bot-x", "bot-x", "bot-y"},
	}

	saved, err := env.svc.UpdateBotSidebarPreferences(ctx, domain.UpdateBotSidebarPreferencesInput{
		PinnedBotIDs: &pinned,
		Layout:       &layout,
	})
	if err != nil {
		t.Fatalf("UpdateBotSidebarPreferences: %v", err)
	}
	if saved.UpdatedAt == nil {
		t.Fatalf("expected UpdatedAt to be set")
	}
	if len(saved.PinnedBotIDs) != 2 || saved.PinnedBotIDs[0] != "bot-default" || saved.PinnedBotIDs[1] != "bot-a" {
		t.Fatalf("unexpected pinned bot ids: %+v", saved.PinnedBotIDs)
	}
	if len(saved.Layout.Groups) != 2 || saved.Layout.Groups[0].ID != "g1" || saved.Layout.Groups[1].ID != "g2" {
		t.Fatalf("expected max-2-level groups, got: %+v", saved.Layout.Groups)
	}
	if saved.Layout.BotGroupByID["bot-x"] != "g2" || saved.Layout.BotGroupByID["bot-y"] != "" {
		t.Fatalf("unexpected botGroupById: %+v", saved.Layout.BotGroupByID)
	}
	if len(saved.Layout.BotOrder) != 2 {
		t.Fatalf("expected deduplicated botOrder, got: %+v", saved.Layout.BotOrder)
	}

	reloaded, err := env.svc.GetBotSidebarPreferences(ctx)
	if err != nil {
		t.Fatalf("GetBotSidebarPreferences reload: %v", err)
	}
	if reloaded.UpdatedAt == nil || *reloaded.UpdatedAt != *saved.UpdatedAt {
		t.Fatalf("expected persisted UpdatedAt=%v, got %v", saved.UpdatedAt, reloaded.UpdatedAt)
	}
	if reloaded.Appearance != nil {
		t.Fatalf("expected nil appearance before first appearance write, got %+v", reloaded.Appearance)
	}

	cards := "cards"
	showRecent := false
	hidden := []string{"tasks", "invalid", "tasks"}
	withAppearance, err := env.svc.UpdateBotSidebarPreferences(ctx, domain.UpdateBotSidebarPreferencesInput{
		Appearance: &domain.BotSidebarAppearancePatch{
			BotLayout:             &cards,
			RecentSessionsEnabled: &showRecent,
			HiddenViewModes:       &hidden,
		},
	})
	if err != nil {
		t.Fatalf("UpdateBotSidebarPreferences appearance: %v", err)
	}
	if withAppearance.Appearance == nil ||
		withAppearance.Appearance.BotLayout != "cards" ||
		withAppearance.Appearance.SessionCenterMode != "hidden" ||
		withAppearance.Appearance.RecentSessionsEnabled != false ||
		withAppearance.Appearance.HostSwitcherEnabled != false ||
		withAppearance.Appearance.ViewSwitcherEnabled != false ||
		len(withAppearance.Appearance.HiddenViewModes) != 1 ||
		withAppearance.Appearance.HiddenViewModes[0] != "tasks" {
		t.Fatalf("unexpected appearance after first write: %+v", withAppearance.Appearance)
	}

	showHost := true
	inlineMode := "inline"
	merged, err := env.svc.UpdateBotSidebarPreferences(ctx, domain.UpdateBotSidebarPreferencesInput{
		Appearance: &domain.BotSidebarAppearancePatch{
			SessionCenterMode:   &inlineMode,
			HostSwitcherEnabled: &showHost,
		},
	})
	if err != nil {
		t.Fatalf("UpdateBotSidebarPreferences appearance patch: %v", err)
	}
	if merged.Appearance == nil ||
		merged.Appearance.BotLayout != "cards" ||
		merged.Appearance.SessionCenterMode != "inline" ||
		merged.Appearance.RecentSessionsEnabled != true ||
		merged.Appearance.HostSwitcherEnabled != true {
		t.Fatalf("expected partial appearance patch to preserve prior fields, got %+v", merged.Appearance)
	}
}

func TestListBotRosterIncludesConversationPreviewsAndStreamingState(t *testing.T) {
	env := setupRouterTestEnv(t)
	ctx := context.Background()

	bot, err := env.svc.CreateBot(ctx, domain.CreateBotInput{
		Name:        "Ops Bot",
		Description: "Server monitoring scope",
	})
	if err != nil {
		t.Fatalf("CreateBot: %v", err)
	}

	now := time.Now().UTC()
	convCreated := now.Add(-5 * time.Minute).Format(time.RFC3339Nano)
	msgTime := now.Add(-1 * time.Minute).Format(time.RFC3339Nano)

	if _, err := env.st.DB().ExecContext(
		ctx,
		`INSERT INTO conversations (id, bot_id, title, scope, created_at, updated_at)
		 VALUES ('conv-ops-1', ?, 'SSL 巡检', 'bot', ?, ?)`,
		bot.ID, convCreated, msgTime,
	); err != nil {
		t.Fatalf("insert conversation: %v", err)
	}

	if _, err := env.st.DB().ExecContext(
		ctx,
		`INSERT INTO conversation_messages (id, conversation_id, sequence, sender_type, sender_id, kind, content_ref, content, metadata, created_at)
		 VALUES ('msg-1', 'conv-ops-1', 1, 'bot', ?, 'text', 'inline', '', '{"status":"streaming","process":{"steps":[{"title":"Checking nginx TLS cert","status":"running"}]}}', ?)`,
		bot.ID, msgTime,
	); err != nil {
		t.Fatalf("insert streaming message: %v", err)
	}

	roster, err := env.svc.ListBotRoster(ctx)
	if err != nil {
		t.Fatalf("ListBotRoster: %v", err)
	}
	var found *domain.BotRosterItem
	for i := range roster {
		if roster[i].ID == bot.ID {
			found = &roster[i]
			break
		}
	}
	if found == nil {
		t.Fatalf("bot %s not found in roster", bot.ID)
	}
	if found.Running != 1 {
		t.Fatalf("expected Running=1 from streaming conversation, got %d", found.Running)
	}
	if found.LastMessagePreview == nil || *found.LastMessagePreview != "Checking nginx TLS cert" {
		t.Fatalf("expected active process step preview, got %v", found.LastMessagePreview)
	}
	if found.LastMessageAt == nil || *found.LastMessageAt != msgTime {
		t.Fatalf("expected LastMessageAt=%q, got %v", msgTime, found.LastMessageAt)
	}

	// Once a newer completed reply lands in the same conversation, an archived conversation
	// still has a stale streaming row, and a done task has a stale running row, Running must drop to 0.
	completedTime := time.Now().UTC().Add(time.Second).Format(time.RFC3339Nano)
	if _, err := env.st.DB().ExecContext(
		ctx,
		`INSERT INTO conversation_messages (id, conversation_id, sequence, sender_type, sender_id, kind, content_ref, content, metadata, created_at)
		 VALUES ('msg-2', 'conv-ops-1', 2, 'bot', ?, 'text', 'inline', '已完成更新', '{"status":"completed"}', ?)`,
		bot.ID, completedTime,
	); err != nil {
		t.Fatalf("insert completed message: %v", err)
	}
	if _, err := env.st.DB().ExecContext(
		ctx,
		`INSERT INTO conversations (id, title, scope, bot_id, archived_at, created_at, updated_at)
		 VALUES ('conv-ops-archived', '已归档', 'bot', ?, ?, ?, ?)`,
		bot.ID, completedTime, convCreated, completedTime,
	); err != nil {
		t.Fatalf("insert archived conversation: %v", err)
	}
	if _, err := env.st.DB().ExecContext(
		ctx,
		`INSERT INTO conversation_messages (id, conversation_id, sequence, sender_type, sender_id, kind, content_ref, content, metadata, created_at)
		 VALUES ('msg-arch', 'conv-ops-archived', 1, 'bot', ?, 'text', 'inline', '', '{"status":"streaming"}', ?)`,
		bot.ID, completedTime,
	); err != nil {
		t.Fatalf("insert archived streaming message: %v", err)
	}
	if _, err := env.st.DB().ExecContext(
		ctx,
		`INSERT INTO tasks (id, title, description, scope, assigned_bot_id, source, status, needs_action, priority, metadata, created_at, updated_at)
		 VALUES ('task-done-stale-run', 'Done Task', '', 'bot', ?, 'schedule', 'done', 0, 'normal', '{}', ?, ?)`,
		bot.ID, convCreated, completedTime,
	); err != nil {
		t.Fatalf("insert done task: %v", err)
	}
	if _, err := env.st.DB().ExecContext(
		ctx,
		`INSERT INTO runs (id, task_id, provider, account_id, model, status, created_at, updated_at)
		 VALUES ('run-stale', 'task-done-stale-run', 'claude', 'acct-1', 'claude-sonnet', 'running', ?, ?)`,
		convCreated, completedTime,
	); err != nil {
		t.Fatalf("insert stale run: %v", err)
	}

	rosterAfter, err := env.svc.ListBotRoster(ctx)
	if err != nil {
		t.Fatalf("ListBotRoster after completion: %v", err)
	}
	foundAfter := (*domain.BotRosterItem)(nil)
	for i := range rosterAfter {
		if rosterAfter[i].ID == bot.ID {
			foundAfter = &rosterAfter[i]
			break
		}
	}
	if foundAfter == nil {
		t.Fatalf("bot %s not found in roster after completion", bot.ID)
	}
	if foundAfter.Running != 0 {
		t.Fatalf("expected Running=0 after completion/archive/done-task, got %d", foundAfter.Running)
	}

	// Pending projectAction confirmation marks PendingConfirmations=1 and suppresses HasUnreadCompletion.
	confirmTime := time.Now().UTC().Add(3 * time.Second).Format(time.RFC3339)
	if _, err := env.st.DB().ExecContext(
		ctx,
		`INSERT INTO conversation_messages (id, conversation_id, sequence, sender_type, sender_id, kind, content_ref, content, metadata, created_at)
		 VALUES ('msg-confirm', 'conv-ops-1', 4, 'bot', ?, 'text', 'inline', '请确认要操作的项目', '{"status":"completed","projectAction":{"title":"多项目检查","status":"pending"}}', ?)`,
		bot.ID, confirmTime,
	); err != nil {
		t.Fatalf("insert pending projectAction message: %v", err)
	}
	rosterConfirm, err := env.svc.ListBotRoster(ctx)
	if err != nil {
		t.Fatalf("ListBotRoster with pending confirmation: %v", err)
	}
	foundConfirm := (*domain.BotRosterItem)(nil)
	for i := range rosterConfirm {
		if rosterConfirm[i].ID == bot.ID {
			foundConfirm = &rosterConfirm[i]
			break
		}
	}
	if foundConfirm == nil {
		t.Fatalf("bot %s not found in roster with pending confirmation", bot.ID)
	}
	if foundConfirm.PendingConfirmations != 1 {
		t.Fatalf("expected PendingConfirmations=1, got %d", foundConfirm.PendingConfirmations)
	}
	if len(foundConfirm.PendingConfirmationConversationIDs) != 1 || foundConfirm.PendingConfirmationConversationIDs[0] != "conv-ops-1" {
		t.Fatalf("expected PendingConfirmationConversationIDs=[conv-ops-1], got %v", foundConfirm.PendingConfirmationConversationIDs)
	}
	if foundConfirm.HasUnreadCompletion {
		t.Fatalf("expected HasUnreadCompletion=false while pending confirmation exists")
	}

	// Resolving the projectAction clears PendingConfirmations.
	if _, err := env.st.DB().ExecContext(
		ctx,
		`UPDATE conversation_messages SET metadata = '{"status":"completed","projectAction":{"title":"多项目检查","status":"confirmed"}}' WHERE id = 'msg-confirm'`,
	); err != nil {
		t.Fatalf("resolve projectAction message: %v", err)
	}
	rosterResolved, err := env.svc.ListBotRoster(ctx)
	if err != nil {
		t.Fatalf("ListBotRoster after resolving confirmation: %v", err)
	}
	for i := range rosterResolved {
		if rosterResolved[i].ID == bot.ID {
			if rosterResolved[i].PendingConfirmations != 0 {
				t.Fatalf("expected PendingConfirmations=0 after confirm, got %d", rosterResolved[i].PendingConfirmations)
			}
			if !rosterResolved[i].HasUnreadCompletion {
				t.Fatalf("expected HasUnreadCompletion=true once confirmation resolved")
			}
		}
	}
}

func TestValidateBotAvatar(t *testing.T) {
	strPtr := func(s string) *string { return &s }

	safeSVG := base64.StdEncoding.EncodeToString([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><circle cx="64" cy="64" r="32"/></svg>`))
	scriptSVG := base64.StdEncoding.EncodeToString([]byte(`<svg><script>alert(1)</script></svg>`))
	externalSVG := base64.StdEncoding.EncodeToString([]byte(`<svg><image href="https://example.com/a.png"/></svg>`))

	validCases := []*string{
		nil,
		strPtr(""),
		strPtr("star:orange"),
		strPtr("brand:botvis"),
		strPtr("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"),
		strPtr("data:image/svg+xml;base64," + safeSVG),
	}
	for _, tc := range validCases {
		if err := validateBotAvatar(tc); err != nil {
			t.Fatalf("expected valid avatar %v, got error: %v", tc, err)
		}
	}

	invalidCases := []*string{
		strPtr("data:text/html;base64,PGh0bWw+PC9odG1sPg=="),
		strPtr("data:image/svg+xml;base64," + scriptSVG),
		strPtr("data:image/svg+xml;base64," + externalSVG),
		strPtr("data:image/png;base64," + strings.Repeat("A", maxCustomBotAvatarURLLength+1)),
	}
	for _, tc := range invalidCases {
		if err := validateBotAvatar(tc); err == nil {
			t.Fatalf("expected invalid avatar to fail validation: %q", (*tc)[:min(len(*tc), 64)])
		}
	}
}

func TestReadLaterSync(t *testing.T) {
	env := setupRouterTestEnv(t)
	ctx := context.Background()
	entry := domain.ReadLaterChange{Kind: "bookmark", ThreadID: "thread", At: 100, Value: map[string]any{"title": "test"}}
	syncEntry := func(since int64, change domain.ReadLaterChange) domain.ReadLaterSyncResult {
		t.Helper()
		result, err := env.svc.SyncReadLater(ctx, domain.ReadLaterSyncInput{Since: since, Changes: []domain.ReadLaterChange{change}})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	first := syncEntry(0, entry)
	removed := entry
	removed.At++
	removed.Value = nil
	syncEntry(first.Revision, removed)
	latest := syncEntry(first.Revision, entry)
	if len(latest.Changes) != 1 || latest.Changes[0].Value != nil || latest.Revision != 2 {
		t.Fatalf("stale save resurrected bookmark: %+v", latest)
	}
}
