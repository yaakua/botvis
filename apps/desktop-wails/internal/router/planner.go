package router

import (
	"math"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/yaakua/botvis/apps/desktop-wails/internal/domain"
)

const DefaultConfirmThreshold = 0.58

// PlanOptions configures routing resolution beyond domain.RouteInput.
type PlanOptions struct {
	ProjectHealth map[string]domain.ProjectHealthObservation
}

var (
	mentionRe         = regexp.MustCompile(`(?:^|[\s(])@([^\s,;)]+)`)
	absPathRe         = regexp.MustCompile(`(?:^|\s)(/(?:Users|Volumes|private|tmp|var|opt|home|srv|Applications)[^\s,;]*)`)
	urlRe             = regexp.MustCompile(`(?i)https?://[^\s<>()]+`)
	sshGitRemoteRe    = regexp.MustCompile(`^git@([^:]+):(.+)$`)
	httpSlugRe        = regexp.MustCompile(`^https?://[^/]+/(.+)$`)
	healthFocusedRe   = regexp.MustCompile(`(?i)(?:\b(?:fail|failed|failing|error|errors|broken|down|unhealthy|health|alert|incident|crash|warning)\b|失败|报错|错误|异常|故障|告警|健康)`)
	portfolioRe       = regexp.MustCompile(`(?i)(?:\b(?:all|every|each)\b|所有|全部|每个|各个|批量|管辖的)`)
	deployRequestRe   = regexp.MustCompile(`(?i)(?:\b(?:deploy|release|rollout)\b|发布|部署)`)
	reviewRequestRe   = regexp.MustCompile(`(?i)(?:\b(?:review|audit|qa|regression)\b|审查|回归)`)
	workerReviewRe    = regexp.MustCompile(`(?i)(?:\b(?:review|test|regression|lint|audit)\b|测试|回归|审查)`)
	workerObserveRe   = regexp.MustCompile(`(?i)(?:\b(?:observe|monitor|status|health|check\s+status)\b|监控|观察|巡检)`)
	workerWriteVerbRe = regexp.MustCompile(`(?i)(?:\b(?:fix|repair|patch|edit|update)\b|修复|修改)`)
	projectExecVerbRe = regexp.MustCompile(`(?i)(?:\b(?:fix|repair|patch|edit|update|check|inspect|audit|review|deploy|release|build|test|run|debug|refactor|implement|clone|scan|logs?|homepage|regression|monitor)\b|修复|修改|检查|查看|排查|部署|发布|构建|测试|运行|重构|实现|巡检|回归|日志|首页)`)
	pureChatHintRe    = regexp.MustCompile(`(?i)(?:\b(?:remember|forget|memory|memories|skill|skills|brainstorm|discuss|explain|summarize|hello|hi|hey|thanks|thank you|advice|opinion|plan|guideline|standard)\b|记住|遗忘|记忆|技能|聊聊|讨论|规范|思路|方案|建议|你好|谢谢|请问|怎么看)`)
	relPathTokenRe    = regexp.MustCompile(`(?:^|\s)([A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)+)`)
	wordSplitRe       = regexp.MustCompile(`[a-z0-9]+`)
)

// ResolveProjectScope filters active projects according to a BotProjectScope specification.
func ResolveProjectScope(scope *domain.BotProjectScope, projects []domain.ProjectInstance) []domain.ProjectInstance {
	effective := domain.DefaultBotProjectScope()
	if scope != nil && strings.TrimSpace(scope.Mode) != "" {
		effective = *scope
	}

	excludeSet := make(map[string]struct{}, len(effective.ExcludeProjectIDs))
	for _, id := range effective.ExcludeProjectIDs {
		if t := strings.TrimSpace(id); t != "" {
			excludeSet[t] = struct{}{}
		}
	}

	out := make([]domain.ProjectInstance, 0, len(projects))
	switch effective.Mode {
	case "explicit":
		includeSet := make(map[string]struct{}, len(effective.ProjectIDs))
		for _, id := range effective.ProjectIDs {
			if t := strings.TrimSpace(id); t != "" {
				includeSet[t] = struct{}{}
			}
		}
		for _, p := range projects {
			if p.Status != "active" {
				continue
			}
			if _, excluded := excludeSet[p.ID]; excluded {
				continue
			}
			if _, ok := includeSet[p.ID]; ok {
				out = append(out, p)
			}
		}
	case "filter":
		rgSet := make(map[string]struct{}, len(effective.RootGroupIDs))
		for _, rg := range effective.RootGroupIDs {
			if t := strings.TrimSpace(rg); t != "" {
				rgSet[t] = struct{}{}
			}
		}
		tagSet := toLowerSet(effective.Tags)
		for _, p := range projects {
			if p.Status != "active" {
				continue
			}
			if _, excluded := excludeSet[p.ID]; excluded {
				continue
			}
			if len(rgSet) > 0 {
				if _, ok := rgSet[p.RootGroupID]; !ok {
					continue
				}
			}
			if len(tagSet) > 0 && !projectMatchesAnyTag(p, tagSet) {
				continue
			}
			out = append(out, p)
		}
	default: // "all"
		for _, p := range projects {
			if p.Status != "active" {
				continue
			}
			if _, excluded := excludeSet[p.ID]; excluded {
				continue
			}
			out = append(out, p)
		}
	}
	return out
}

// DeriveDynamicExecutorSpec derives a dynamic execution profile for a task/run from the Bot and request.
func DeriveDynamicExecutorSpec(bot *domain.BotProfile, text string, project *domain.ProjectInstance) *domain.DynamicExecutorSpec {
	wRole := workerRoleFor(project, text)
	spec := &domain.DynamicExecutorSpec{
		RoleHint: wRole,
	}
	if bot != nil {
		spec.Provider = firstNonEmptyStr(bot.DefaultProvider, bot.Provider)
		spec.Model = firstNonEmptyStr(bot.DefaultModel, bot.Model)
		spec.PermissionMode = bot.PermissionMode
		if len(bot.SkillIDs) > 0 {
			spec.SkillIDs = append([]string{}, bot.SkillIDs...)
		}
	}
	switch {
	case deployRequestRe.MatchString(text):
		spec.RoleHint = "release-check"
		spec.PermissionMode = "approval_required"
	case wRole == "reviewer":
		spec.RoleHint = "code-review"
		spec.PermissionMode = "read_only"
	case wRole == "observer":
		spec.RoleHint = "readonly-audit"
		spec.PermissionMode = "read_only"
	case project != nil && (project.Kind == "web" || containsString(project.DerivedTags, "web")):
		spec.RoleHint = "frontend-worker"
	}
	if spec.PermissionMode == "" {
		spec.PermissionMode = "workspace_write"
	}
	return spec
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

type tagRule struct {
	re  *regexp.Regexp
	tag string
}

var tagRules = []tagRule{
	{regexp.MustCompile(`(?i)(?:\b(?:websites?|web|frontend|site|sites|ssl|seo|html|css)\b|网站|网页|首页|站点)`), "web"},
	{regexp.MustCompile(`(?i)\bnext(?:\.js|js)?\b`), "nextjs"},
	{regexp.MustCompile(`(?i)\bastro\b`), "astro"},
	{regexp.MustCompile(`(?i)\bvite\b`), "vite"},
	{regexp.MustCompile(`(?i)\bnuxt\b`), "nuxt"},
	{regexp.MustCompile(`(?i)\bsvelte\b`), "svelte"},
	{regexp.MustCompile(`(?i)(?:\b(?:ios|macos|iphone|ipad|xcode|swift|swiftui|cocoapods)\b|苹果|桌面端)`), "apple"},
	{regexp.MustCompile(`(?i)(?:\belectron\b|桌面软件|桌面应用)`), "desktop"},
	{regexp.MustCompile(`(?i)(?:\b(?:android|gradle|kotlin)\b|安卓)`), "android"},
	{regexp.MustCompile(`(?i)\bflutter\b`), "flutter"},
	{regexp.MustCompile(`(?i)(?:\b(?:expo|react-native|mobile)\b|移动端|手机端|\bapp\b)`), "mobile"},
	{regexp.MustCompile(`(?i)(?:\b(?:deploy|deployment|release|cnb|docker|kubernetes|k8s|helm|terraform|infra|ci|cd)\b|发布|部署|运维|基础设施)`), "infra"},
	{regexp.MustCompile(`(?i)(?:\b(?:deploy|deployment|release|cnb)\b|发布|部署)`), "deployable"},
	{regexp.MustCompile(`(?i)(?:\b(?:python|django|fastapi|flask)\b)`), "python"},
	{regexp.MustCompile(`(?i)(?:\b(?:golang|go\s+service|go\s+module)\b|\bgo\b)`), "go"},
	{regexp.MustCompile(`(?i)(?:\b(?:rust|cargo)\b)`), "rust"},
	{regexp.MustCompile(`(?i)(?:\b(?:java|maven|spring)\b)`), "java"},
	{regexp.MustCompile(`(?i)(?:\b(?:test|testing|regression|qa|lint|audit)\b|测试|回归|质检)`), "qa"},
}

var (
	capReadRe   = regexp.MustCompile(`(?i)(?:\b(?:read|inspect|check|audit|status|health|logs?|monitor)\b|检查|查看|状态|日志|监控|健康)`)
	capWriteRe  = regexp.MustCompile(`(?i)(?:\b(?:fix|implement|build|refactor|update|edit|add|write|patch)\b|修复|实现|修改|新增|重构|优化)`)
	capTestRe   = regexp.MustCompile(`(?i)(?:\b(?:tests?|testing|verify|regression|lint|review)\b|测试|验证|回归|审查)`)
	capDeployRe = regexp.MustCompile(`(?i)(?:\b(?:deploy|release|publish|rollout|rollback)\b|部署|发布|上线|回滚)`)
)

var keywordStopwords = map[string]struct{}{
	"the": {}, "and": {}, "for": {}, "with": {}, "from": {}, "into": {}, "that": {}, "this": {},
	"check": {}, "fix": {}, "update": {}, "build": {}, "test": {}, "tests": {}, "run": {},
	"please": {}, "error": {}, "errors": {}, "status": {}, "health": {}, "project": {}, "projects": {},
	"app": {}, "apps": {}, "repo": {}, "repos": {}, "service": {}, "services": {}, "logs": {},
	"deploy": {}, "release": {}, "review": {}, "audit": {}, "issue": {}, "bug": {}, "all": {},
}

// ParseMentionsAndPaths extracts @bot, @project, filesystem path, and URL mentions from text.
func ParseMentionsAndPaths(text string, bots []domain.BotProfile, projects []domain.ProjectInstance) domain.ParsedMentions {
	rawMatches := mentionRe.FindAllStringSubmatch(text, -1)
	rawTokens := make([]string, 0, len(rawMatches))
	for _, m := range rawMatches {
		if len(m) < 2 {
			continue
		}
		tok := strings.TrimRight(strings.TrimSpace(m[1]), ".,!?;:")
		if tok != "" {
			rawTokens = append(rawTokens, tok)
		}
	}

	botTokens := []string{}
	projectTokens := []string{}
	for _, tok := range rawTokens {
		for _, b := range bots {
			if botMatchesToken(b, tok) {
				botTokens = append(botTokens, tok)
				break
			}
		}
		for _, p := range projects {
			if projectMatchesToken(p, tok) {
				projectTokens = append(projectTokens, tok)
				break
			}
		}
	}

	var botPtr, projPtr, pathPtr, urlPtr *string
	if len(botTokens) > 0 {
		b := botTokens[0]
		botPtr = &b
	}
	if len(projectTokens) > 0 {
		p := projectTokens[0]
		projPtr = &p
	}

	if m := absPathRe.FindStringSubmatch(text); len(m) > 1 {
		clean := filepath.Clean(m[1])
		pathPtr = &clean
	}
	if m := urlRe.FindString(text); m != "" {
		clean := strings.TrimRight(m, ".,!?;:")
		urlPtr = &clean
	}

	return domain.ParsedMentions{
		Bot:           botPtr,
		Project:       projPtr,
		Path:          pathPtr,
		URL:           urlPtr,
		Tokens:        rawTokens,
		BotTokens:     botTokens,
		ProjectTokens: projectTokens,
	}
}

// InferTags extracts domain/technology tags from natural-language text.
func InferTags(text string) []string {
	normalized := strings.ToLower(text)
	seen := make(map[string]struct{})
	tags := []string{}
	for _, rule := range tagRules {
		if rule.re.MatchString(normalized) {
			if _, ok := seen[rule.tag]; !ok {
				seen[rule.tag] = struct{}{}
				tags = append(tags, rule.tag)
			}
		}
	}
	return tags
}

// InferCapabilities extracts desired execution capabilities (read/write/test/deploy) from text.
func InferCapabilities(text string) []string {
	normalized := strings.ToLower(text)
	caps := []string{}
	if capReadRe.MatchString(normalized) {
		caps = append(caps, "read")
	}
	if capWriteRe.MatchString(normalized) {
		caps = append(caps, "write")
	}
	if capTestRe.MatchString(normalized) {
		caps = append(caps, "test")
	}
	if capDeployRe.MatchString(normalized) {
		caps = append(caps, "deploy")
	}
	return caps
}

// BuildRoutePlan scores projects and selects the target bot/worker/portfolio plan.
func BuildRoutePlan(
	input domain.RouteInput,
	projects []domain.ProjectInstance,
	bots []domain.BotProfile,
	opts PlanOptions,
) domain.RoutePlan {
	mentions := ParseMentionsAndPaths(input.Text, bots, projects)
	requestedTags := InferTags(input.Text)
	requestedCaps := InferCapabilities(input.Text)
	healthFocused := healthFocusedRe.MatchString(input.Text)

	confirmThreshold := input.ConfirmThreshold
	if confirmThreshold <= 0 {
		confirmThreshold = DefaultConfirmThreshold
	}

	var explicitProject *domain.ProjectInstance
	var explicitSource string

	if mentions.Project != nil {
		for i := range projects {
			if projectMatchesToken(projects[i], *mentions.Project) {
				explicitProject = &projects[i]
				explicitSource = "explicit @Project mention"
				break
			}
		}
	}
	if explicitProject == nil && mentions.Path != nil {
		candPaths := candidateResolvedPaths(*mentions.Path)
		for i := range projects {
			if projectMatchesPath(projects[i], candPaths) {
				explicitProject = &projects[i]
				explicitSource = "explicit project path"
				break
			}
		}
	}
	if explicitProject == nil && mentions.URL != nil {
		for i := range projects {
			if projectMatchesURL(projects[i], *mentions.URL) {
				explicitProject = &projects[i]
				explicitSource = "explicit project URL"
				break
			}
		}
	}

	var explicitBot *domain.BotProfile
	if mentions.Bot != nil {
		for i := range bots {
			if botMatchesToken(bots[i], *mentions.Bot) {
				explicitBot = &bots[i]
				break
			}
		}
	}

	activeBot := explicitBot
	if activeBot == nil && input.CurrentBotID != nil && *input.CurrentBotID != "" {
		for i := range bots {
			if bots[i].ID == *input.CurrentBotID {
				b := bots[i]
				activeBot = &b
				break
			}
		}
	}

	// Determine managed candidate pool according to activeBot.ProjectScope when present.
	scopedProjects := projects
	if activeBot != nil && activeBot.ProjectScope != nil && activeBot.ProjectScope.Mode != "" {
		scopedProjects = ResolveProjectScope(activeBot.ProjectScope, projects)
		// Preserve an explicitly named @Project even if outside default scope.
		if explicitProject != nil {
			found := false
			for _, sp := range scopedProjects {
				if sp.ID == explicitProject.ID {
					found = true
					break
				}
			}
			if !found {
				scopedProjects = append(scopedProjects, *explicitProject)
			}
		}
	}

	candidatePool := make([]domain.ProjectInstance, 0, len(scopedProjects))
	for _, p := range scopedProjects {
		if p.Status == "active" || (explicitProject != nil && p.ID == explicitProject.ID) {
			candidatePool = append(candidatePool, p)
		}
	}

	normalizedText := strings.ToLower(input.Text)
	relPaths := extractRelPathTokens(normalizedText)
	textKeywords := extractMeaningfulKeywords(normalizedText)

	// Bot-scoped conversations (not bound to a specific project) stay in bot_chat even when
	// the user mentions @project, a path, or a URL. Mentioned projects are attached as
	// TargetProjects context so the active Bot can judge whether to answer/execute directly
	// or dispatch a project task.
	currentProjectEmpty := input.CurrentProjectID == nil || *input.CurrentProjectID == ""
	if input.ConversationScope == "bot" && currentProjectEmpty {
		bot := selectBot(input, bots, mentions, nil, requestedTags)
		referencedProjects := make([]domain.ProjectInstance, 0, len(mentions.ProjectTokens)+1)
		seenRef := make(map[string]struct{})
		for _, tok := range mentions.ProjectTokens {
			for i := range projects {
				if projectMatchesToken(projects[i], tok) {
					if _, dup := seenRef[projects[i].ID]; !dup {
						seenRef[projects[i].ID] = struct{}{}
						referencedProjects = append(referencedProjects, projects[i])
					}
					break
				}
			}
		}
		if explicitProject != nil {
			if _, dup := seenRef[explicitProject.ID]; !dup {
				seenRef[explicitProject.ID] = struct{}{}
				referencedProjects = append(referencedProjects, *explicitProject)
			}
		}
		var primaryHint *domain.ProjectInstance
		if len(referencedProjects) > 0 {
			primaryHint = &referencedProjects[0]
		}
		reasons := []string{"unbound bot conversation (no project binding required)"}
		if len(referencedProjects) > 0 {
			reasons = []string{"bot conversation with referenced project context (bot decides whether to dispatch)"}
		}
		reqConfirm := false
		return domain.RoutePlan{
			Status:               "ready",
			IntentKind:           "bot_chat",
			Bot:                  bot,
			WorkerBot:            nil,
			Project:              nil,
			TargetProjects:       referencedProjects,
			ExecutorSpec:         DeriveDynamicExecutorSpec(bot, input.Text, primaryHint),
			Candidates:           []domain.RouteCandidate{},
			TaskScope:            "bot",
			WorkerRole:           "worker",
			Reasons:              reasons,
			ExplicitMentions:     &mentions,
			InferredTags:         requestedTags,
			InferredCapabilities: requestedCaps,
			RequiresConfirmation: &reqConfirm,
		}
	}

	// Pure unbound Bot chat detection: no explicit project/path/URL, no bound project scope,
	// no portfolio fan-out, and either pure chat hint or no project-execution verb & no alias match.
	isPortfolioText := portfolioRe.MatchString(input.Text)
	if explicitProject == nil && mentions.Path == nil && mentions.URL == nil && currentProjectEmpty && !isPortfolioText {
		hasAliasHit := false
		for _, proj := range candidatePool {
			if strings.TrimSpace(proj.Name) != "" && len(proj.Name) >= 3 && strings.Contains(normalizedText, strings.ToLower(proj.Name)) {
				hasAliasHit = true
				break
			}
			for _, a := range proj.Aliases {
				if len(a) >= 3 && strings.Contains(normalizedText, strings.ToLower(a)) {
					hasAliasHit = true
					break
				}
			}
			if hasAliasHit {
				break
			}
		}
		hasExecIntent := projectExecVerbRe.MatchString(input.Text)
		hasPureChatHint := pureChatHintRe.MatchString(input.Text)
		if !hasAliasHit && len(relPaths) == 0 && (!hasExecIntent || (hasPureChatHint && len(requestedTags) == 0)) {
			bot := selectBot(input, bots, mentions, nil, requestedTags)
			reqConfirm := false
			return domain.RoutePlan{
				Status:               "ready",
				IntentKind:           "bot_chat",
				Bot:                  bot,
				WorkerBot:            nil,
				Project:              nil,
				TargetProjects:       []domain.ProjectInstance{},
				ExecutorSpec:         DeriveDynamicExecutorSpec(bot, input.Text, nil),
				Candidates:           []domain.RouteCandidate{},
				TaskScope:            "bot",
				WorkerRole:           "worker",
				Reasons:              []string{"unbound bot conversation (no project binding required)"},
				ExplicitMentions:     &mentions,
				InferredTags:         requestedTags,
				InferredCapabilities: requestedCaps,
				RequiresConfirmation: &reqConfirm,
			}
		}
	}

	recentIdxMap := make(map[string]int, len(input.RecentProjectIDs))
	for idx, pid := range input.RecentProjectIDs {
		if _, exists := recentIdxMap[pid]; !exists {
			recentIdxMap[pid] = idx
		}
	}

	candidates := make([]domain.RouteCandidate, 0, len(candidatePool))
	for _, proj := range candidatePool {
		score := 0.0
		reasons := []string{}

		// 1. Explicit @Project / path / URL
		if explicitProject != nil && explicitProject.ID == proj.ID {
			score += 100
			reasons = append(reasons, explicitSource)
		}

		// 2. Current conversation scope
		if input.CurrentProjectID != nil && *input.CurrentProjectID == proj.ID {
			if input.ConversationScope == "project" {
				score += 72
			} else {
				score += 34
			}
			reasons = append(reasons, "current conversation scope")
		}

		// 3. Explicit @Bot domain affinity
		if explicitBot != nil {
			botTagSet := toLowerSet(append(append([]string{}, explicitBot.Tags...), explicitBot.AllowedTags...))
			projTagList := append(append([]string{}, proj.UserTags...), proj.DerivedTags...)
			projTagList = append(projTagList, proj.Kind)
			matchedAffinity := false
			for _, pt := range projTagList {
				if _, ok := botTagSet[strings.ToLower(pt)]; ok {
					matchedAffinity = true
					break
				}
			}
			if matchedAffinity {
				score += 12
				reasons = append(reasons, "matches @"+explicitBot.Name+" domain")
			}
			for _, rg := range explicitBot.AllowedRootGroupIDs {
				if rg == proj.RootGroupID {
					score += 10
					reasons = append(reasons, "in @"+explicitBot.Name+" root group")
					break
				}
			}
		}

		// 4. Exact project aliases & name match (word boundary > substring)
		aliasValues := make([]string, 0, 1+len(proj.Aliases))
		if strings.TrimSpace(proj.Name) != "" {
			aliasValues = append(aliasValues, proj.Name)
		}
		for _, a := range proj.Aliases {
			if strings.TrimSpace(a) != "" {
				aliasValues = append(aliasValues, a)
			}
		}

		aliasMatched := false
		for _, alias := range aliasValues {
			lowerAlias := strings.ToLower(alias)
			wordRe, err := regexp.Compile(`(?i)(?:^|[^a-z0-9_-])` + regexp.QuoteMeta(lowerAlias) + `(?:$|[^a-z0-9_-])`)
			if err == nil && wordRe.MatchString(normalizedText) {
				score += 62
				reasons = append(reasons, "exact project alias match: "+alias)
				aliasMatched = true
				break
			}
		}
		if !aliasMatched {
			for _, alias := range aliasValues {
				lowerAlias := strings.ToLower(alias)
				if len(lowerAlias) >= 3 && strings.Contains(normalizedText, lowerAlias) {
					score += 38
					reasons = append(reasons, "project name or alias in request")
					aliasMatched = true
					break
				}
			}
		}

		// 5. Project tags & framework capabilities (userTags > derivedTags > kind)
		userTagSet := toLowerSet(proj.UserTags)
		derivedTagSet := toLowerSet(proj.DerivedTags)
		userMatches := []string{}
		derivedMatches := []string{}
		kindMatched := false
		for _, tag := range requestedTags {
			lt := strings.ToLower(tag)
			if _, ok := userTagSet[lt]; ok {
				userMatches = append(userMatches, tag)
			} else if _, ok := derivedTagSet[lt]; ok {
				derivedMatches = append(derivedMatches, tag)
			} else if strings.ToLower(proj.Kind) == lt {
				kindMatched = true
			}
		}
		if len(userMatches) > 0 {
			score += float64(22 * len(userMatches))
			reasons = append(reasons, "matching user tags: "+strings.Join(userMatches, ", "))
		}
		if len(derivedMatches) > 0 {
			score += float64(16 * len(derivedMatches))
			reasons = append(reasons, "matching derived tags: "+strings.Join(derivedMatches, ", "))
		}
		if kindMatched {
			score += 14
			reasons = append(reasons, "matching project kind: "+proj.Kind)
		}

		// 6. Relative path segment match (below tag, above keyword)
		relPathMatched := false
		if len(relPaths) > 0 {
			slashReal := strings.ToLower(filepath.ToSlash(proj.RealPath))
			for _, rp := range relPaths {
				if strings.HasSuffix(slashReal, "/"+rp) || strings.Contains(slashReal, "/"+rp+"/") {
					score += 12
					reasons = append(reasons, "matching relative path: "+rp)
					relPathMatched = true
					break
				}
			}
		}

		// 7. Keyword overlap on name/alias/dir tokens when no alias or path match fired
		if !aliasMatched && !relPathMatched && len(textKeywords) > 0 {
			projTokens := projectKeywordSet(proj)
			kwHits := 0
			for kw := range textKeywords {
				if _, ok := projTokens[kw]; ok {
					kwHits++
				}
			}
			if kwHits > 0 {
				kwBoost := float64(kwHits * 8)
				if kwBoost > 16 {
					kwBoost = 16
				}
				score += kwBoost
				reasons = append(reasons, "matching project keywords")
			}
		}

		// 8. Recent project continuity
		if rIdx, ok := recentIdxMap[proj.ID]; ok {
			recencyBoost := 16 - rIdx*3
			if recencyBoost < 4 {
				recencyBoost = 4
			}
			score += float64(recencyBoost)
			reasons = append(reasons, "recent project continuity")
		}

		// 9. Project health status
		health := effectiveHealth(proj, opts.ProjectHealth)
		if healthFocused {
			switch health {
			case "failing":
				score += 18
				reasons = append(reasons, "project health is failing")
			case "warning":
				score += 10
				reasons = append(reasons, "project health has warnings")
			}
		} else if health == "failing" {
			score += 2
		}

		if proj.Kind != "unknown" && len(requestedTags) == 0 && score == 0 {
			score += 4
			reasons = append(reasons, "recognized project")
		}

		confidence := math.Min(1, math.Max(0, math.Round(score)/100))
		candidates = append(candidates, domain.RouteCandidate{
			Project:    proj,
			Score:      score,
			Confidence: confidence,
			Reasons:    reasons,
		})
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].Score != candidates[j].Score {
			return candidates[i].Score > candidates[j].Score
		}
		return candidates[i].Project.Name < candidates[j].Project.Name
	})

	portfolioQuery := explicitProject == nil &&
		mentions.Path == nil &&
		mentions.URL == nil &&
		currentProjectEmpty &&
		isPortfolioText

	if portfolioQuery {
		matched := candidates
		if len(requestedTags) > 0 {
			reqSet := toLowerSet(requestedTags)
			filtered := []domain.RouteCandidate{}
			for _, c := range candidates {
				if projectMatchesAnyTag(c.Project, reqSet) {
					filtered = append(filtered, c)
				}
			}
			matched = filtered
		}

		if healthFocused {
			hasDegraded := false
			for _, c := range matched {
				h := effectiveHealth(c.Project, opts.ProjectHealth)
				if h == "failing" || h == "warning" {
					hasDegraded = true
					break
				}
			}
			if hasDegraded {
				filtered := []domain.RouteCandidate{}
				for _, c := range matched {
					h := effectiveHealth(c.Project, opts.ProjectHealth)
					if h == "failing" || h == "warning" {
						filtered = append(filtered, c)
					}
				}
				matched = filtered
			}
		}

		targetProjects := make([]domain.ProjectInstance, 0, len(matched))
		for _, c := range matched {
			targetProjects = append(targetProjects, c.Project)
		}
		bot := selectBot(input, bots, mentions, nil, requestedTags)
		wRole := workerRoleFor(nil, input.Text)
		wBot := selectWorkerBot(bots, wRole, nil, requestedTags)

		if len(targetProjects) == 0 {
			reqConfirm := true
			return domain.RoutePlan{
				Status:               "no_match",
				IntentKind:           "portfolio_fanout",
				Bot:                  bot,
				WorkerBot:            wBot,
				Project:              nil,
				TargetProjects:       []domain.ProjectInstance{},
				ExecutorSpec:         DeriveDynamicExecutorSpec(bot, input.Text, nil),
				Candidates:           topCandidates(candidates, 5),
				TaskScope:            "portfolio",
				WorkerRole:           wRole,
				Reasons:              []string{"portfolio request matched no active projects"},
				ExplicitMentions:     &mentions,
				InferredTags:         requestedTags,
				InferredCapabilities: requestedCaps,
				RequiresConfirmation: &reqConfirm,
			}
		}

		topConf := matched[0].Confidence
		status := "needs_confirmation"
		if len(targetProjects) >= 2 || topConf >= confirmThreshold || (activeBot != nil && len(targetProjects) >= 1) {
			status = "ready"
		}
		reqConfirm := status != "ready"

		if bot == nil {
			for i := range bots {
				if bots[i].Role == "supervisor" && bots[i].Enabled {
					b := bots[i]
					bot = &b
					break
				}
			}
		}

		reasons := []string{}
		if status == "ready" {
			reasons = append(reasons, formatPortfolioReason(len(targetProjects), requestedTags)...)
		} else {
			reasons = append(reasons, "portfolio route confidence is below confirmation threshold")
			reasons = append(reasons, matched[0].Reasons...)
		}

		candLimit := 5
		if status == "ready" {
			candLimit = 20
		}

		return domain.RoutePlan{
			Status:               status,
			IntentKind:           "portfolio_fanout",
			Bot:                  bot,
			WorkerBot:            wBot,
			Project:              nil,
			TargetProjects:       targetProjects,
			ExecutorSpec:         DeriveDynamicExecutorSpec(bot, input.Text, nil),
			Candidates:           topCandidates(matched, candLimit),
			TaskScope:            "portfolio",
			WorkerRole:           wRole,
			Reasons:              reasons,
			ExplicitMentions:     &mentions,
			InferredTags:         requestedTags,
			InferredCapabilities: requestedCaps,
			RequiresConfirmation: &reqConfirm,
		}
	}

	var selected *domain.ProjectInstance
	var selectedCand *domain.RouteCandidate
	if explicitProject != nil {
		selected = explicitProject
	} else if len(candidates) > 0 {
		p := candidates[0].Project
		selected = &p
	}
	if selected != nil {
		for i := range candidates {
			if candidates[i].Project.ID == selected.ID {
				selectedCand = &candidates[i]
				break
			}
		}
	}

	bot := selectBot(input, bots, mentions, selected, requestedTags)
	wRole := workerRoleFor(selected, input.Text)
	wBot := selectWorkerBot(bots, wRole, selected, requestedTags)

	reasons := []string{}
	if selectedCand != nil {
		reasons = append(reasons, selectedCand.Reasons...)
	}
	if mentions.Bot != nil {
		reasons = append(reasons, "explicit @Bot mention")
	}

	if selected == nil {
		scope := "bot"
		if input.ConversationScope == "project" {
			scope = "project"
		} else if len(requestedTags) > 0 {
			scope = "portfolio"
		}
		reqConfirm := true
		return domain.RoutePlan{
			Status:               "no_match",
			IntentKind:           "single_project",
			Bot:                  bot,
			WorkerBot:            wBot,
			Project:              nil,
			TargetProjects:       []domain.ProjectInstance{},
			ExecutorSpec:         DeriveDynamicExecutorSpec(bot, input.Text, nil),
			Candidates:           topCandidates(candidates, 5),
			TaskScope:            scope,
			WorkerRole:           wRole,
			Reasons:              []string{"no active project matched the request"},
			ExplicitMentions:     &mentions,
			InferredTags:         requestedTags,
			InferredCapabilities: requestedCaps,
			RequiresConfirmation: &reqConfirm,
		}
	}

	hasExplicitScope := explicitProject != nil ||
		(input.CurrentProjectID != nil && *input.CurrentProjectID != "" && input.ConversationScope == "project")
	effectiveThreshold := confirmThreshold
	if hasExplicitScope {
		effectiveThreshold = 0.2
	}

	ambiguous := !hasExplicitScope &&
		len(candidates) >= 2 &&
		candidates[0].Score > 0 &&
		candidates[1].Score > 0 &&
		(candidates[0].Score-candidates[1].Score) < 10 &&
		candidates[1].Confidence >= 0.35

	status := "needs_confirmation"
	if selectedCand != nil && selectedCand.Confidence >= effectiveThreshold && !ambiguous {
		status = "ready"
	}
	reqConfirm := status != "ready"

	var planProject *domain.ProjectInstance
	targetProjects := []domain.ProjectInstance{}
	if status == "ready" {
		p := *selected
		planProject = &p
		targetProjects = []domain.ProjectInstance{p}
	} else if ambiguous {
		reasons = append([]string{"ambiguous match across multiple candidate projects"}, reasons...)
	} else {
		reasons = append([]string{"route confidence is below confirmation threshold"}, reasons...)
	}

	return domain.RoutePlan{
		Status:               status,
		IntentKind:           "single_project",
		Bot:                  bot,
		WorkerBot:            wBot,
		Project:              planProject,
		TargetProjects:       targetProjects,
		ExecutorSpec:         DeriveDynamicExecutorSpec(bot, input.Text, planProject),
		Candidates:           topCandidates(candidates, 5),
		TaskScope:            "project",
		WorkerRole:           wRole,
		Reasons:              reasons,
		ExplicitMentions:     &mentions,
		InferredTags:         requestedTags,
		InferredCapabilities: requestedCaps,
		RequiresConfirmation: &reqConfirm,
	}
}

func selectBot(
	input domain.RouteInput,
	bots []domain.BotProfile,
	mentions domain.ParsedMentions,
	selectedProject *domain.ProjectInstance,
	requestedTags []string,
) *domain.BotProfile {
	if mentions.Bot != nil {
		for i := range bots {
			if botMatchesToken(bots[i], *mentions.Bot) {
				b := bots[i]
				return &b
			}
		}
		return nil
	}

	if input.CurrentBotID != nil && *input.CurrentBotID != "" {
		for i := range bots {
			if bots[i].ID == *input.CurrentBotID && bots[i].Enabled {
				b := bots[i]
				return &b
			}
		}
	}

	enabled := make([]domain.BotProfile, 0, len(bots))
	for _, b := range bots {
		if b.Enabled {
			enabled = append(enabled, b)
		}
	}

	normalized := strings.ToLower(input.Text)
	if deployRequestRe.MatchString(normalized) {
		for i := range enabled {
			b := enabled[i]
			if b.Role == "domain" && (containsString(b.Tags, "infra") || containsString(b.Tags, "deployable")) {
				return &b
			}
		}
	}
	if reviewRequestRe.MatchString(normalized) {
		for i := range enabled {
			if enabled[i].Role == "reviewer" {
				b := enabled[i]
				return &b
			}
		}
	}

	if selectedProject != nil || len(requestedTags) > 0 {
		projTags := toLowerSet(requestedTags)
		if selectedProject != nil {
			for _, t := range selectedProject.UserTags {
				projTags[strings.ToLower(t)] = struct{}{}
			}
			for _, t := range selectedProject.DerivedTags {
				projTags[strings.ToLower(t)] = struct{}{}
			}
		}
		for i := range enabled {
			b := enabled[i]
			if b.Role == "domain" && len(b.Tags) > 0 {
				for _, bt := range b.Tags {
					if _, ok := projTags[strings.ToLower(bt)]; ok {
						return &b
					}
				}
			}
		}
	}

	for i := range enabled {
		if enabled[i].Role == "supervisor" {
			b := enabled[i]
			return &b
		}
	}
	if len(enabled) > 0 {
		b := enabled[0]
		return &b
	}
	return nil
}

func workerRoleFor(project *domain.ProjectInstance, text string) string {
	normalized := strings.ToLower(text)
	if workerReviewRe.MatchString(normalized) {
		return "reviewer"
	}
	if workerObserveRe.MatchString(normalized) && !workerWriteVerbRe.MatchString(normalized) {
		return "observer"
	}
	_ = project
	return "worker"
}

func selectWorkerBot(
	bots []domain.BotProfile,
	workerRole string,
	project *domain.ProjectInstance,
	requestedTags []string,
) *domain.BotProfile {
	roleMatches := []domain.BotProfile{}
	for _, b := range bots {
		if b.Enabled && b.Role == workerRole {
			roleMatches = append(roleMatches, b)
		}
	}
	if len(roleMatches) == 0 {
		return nil
	}

	projTags := toLowerSet(requestedTags)
	if project != nil {
		for _, t := range project.UserTags {
			projTags[strings.ToLower(t)] = struct{}{}
		}
		for _, t := range project.DerivedTags {
			projTags[strings.ToLower(t)] = struct{}{}
		}
		if project.Kind != "" {
			projTags[strings.ToLower(project.Kind)] = struct{}{}
		}
	}

	bestIdx := 0
	bestScore := -1
	for idx, bot := range roleMatches {
		score := 0
		for _, bt := range bot.Tags {
			if _, ok := projTags[strings.ToLower(bt)]; ok {
				score += 10
			}
		}
		if project != nil && containsString(bot.AllowedRootGroupIDs, project.RootGroupID) {
			score += 5
		}
		if score > bestScore {
			bestScore = score
			bestIdx = idx
		}
	}
	b := roleMatches[bestIdx]
	return &b
}

func normalizeToken(value string) string {
	v := strings.TrimSpace(value)
	v = strings.TrimPrefix(v, "@")
	v = strings.TrimRight(v, ".,!?;:")
	return strings.ToLower(v)
}

func botMatchesToken(bot domain.BotProfile, token string) bool {
	norm := normalizeToken(token)
	if norm == "" {
		return false
	}
	return normalizeToken(bot.ID) == norm ||
		normalizeToken(bot.Name) == norm ||
		normalizeToken(bot.Role) == norm
}

func projectMatchesToken(project domain.ProjectInstance, token string) bool {
	norm := normalizeToken(token)
	if norm == "" {
		return false
	}
	if normalizeToken(project.ID) == norm ||
		normalizeToken(project.Name) == norm ||
		normalizeToken(filepath.Base(project.RealPath)) == norm {
		return true
	}
	for _, a := range project.Aliases {
		if normalizeToken(a) == norm {
			return true
		}
	}
	return false
}

func candidateResolvedPaths(raw string) []string {
	clean := filepath.Clean(raw)
	out := []string{clean}
	if eval, err := filepath.EvalSymlinks(clean); err == nil {
		evalClean := filepath.Clean(eval)
		if evalClean != clean {
			out = append(out, evalClean)
		}
	} else {
		// Also check if parent resolves (e.g. macOS /var -> /private/var).
		parent := filepath.Dir(clean)
		if evalParent, err := filepath.EvalSymlinks(parent); err == nil {
			joined := filepath.Join(evalParent, filepath.Base(clean))
			if joined != clean {
				out = append(out, joined)
			}
		}
	}
	_ = os.PathSeparator
	return out
}

func projectMatchesPath(project domain.ProjectInstance, candidates []string) bool {
	realP := filepath.Clean(project.RealPath)
	workP := filepath.Clean(project.WorkspaceRoot)
	for _, cand := range candidates {
		if cand == realP || cand == workP || strings.HasPrefix(cand, realP+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

func normalizeRepoURL(raw string) string {
	u := strings.ToLower(strings.TrimSpace(raw))
	if m := sshGitRemoteRe.FindStringSubmatch(u); len(m) == 3 {
		u = "https://" + m[1] + "/" + m[2]
	}
	u = strings.TrimSuffix(u, ".git")
	u = strings.TrimRight(u, "/")
	return u
}

func extractURLSlug(normURL string) string {
	if m := httpSlugRe.FindStringSubmatch(normURL); len(m) == 2 {
		return m[1]
	}
	return ""
}

func projectMatchesURL(project domain.ProjectInstance, rawURL string) bool {
	normInput := normalizeRepoURL(rawURL)
	if project.RemoteURL != nil && *project.RemoteURL != "" {
		normRemote := normalizeRepoURL(*project.RemoteURL)
		if normRemote == normInput {
			return true
		}
		inSlug := extractURLSlug(normInput)
		remSlug := extractURLSlug(normRemote)
		if inSlug != "" && remSlug != "" && (inSlug == remSlug || strings.HasPrefix(inSlug, remSlug+"/")) {
			return true
		}
	}
	parsed, err := url.Parse(rawURL)
	if err == nil && parsed.Hostname() != "" {
		host := strings.TrimPrefix(strings.ToLower(parsed.Hostname()), "www.")
		cands := append([]string{project.Name}, project.Aliases...)
		for _, c := range cands {
			lc := strings.ToLower(c)
			if lc == host || (len(lc) >= 4 && strings.Contains(host, lc)) {
				return true
			}
		}
	}
	return false
}

func extractRelPathTokens(normalizedText string) []string {
	matches := relPathTokenRe.FindAllStringSubmatch(normalizedText, -1)
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		tok := strings.Trim(m[1], "/.,!?;:")
		if strings.HasPrefix(tok, "http:") || strings.HasPrefix(tok, "https:") {
			continue
		}
		if tok != "" {
			out = append(out, tok)
		}
	}
	return out
}

func extractMeaningfulKeywords(normalizedText string) map[string]struct{} {
	tokens := wordSplitRe.FindAllString(normalizedText, -1)
	out := make(map[string]struct{})
	for _, tok := range tokens {
		if len(tok) < 3 {
			continue
		}
		if _, stop := keywordStopwords[tok]; stop {
			continue
		}
		out[tok] = struct{}{}
	}
	return out
}

func projectKeywordSet(p domain.ProjectInstance) map[string]struct{} {
	out := make(map[string]struct{})
	addFrom := func(s string) {
		for _, w := range wordSplitRe.FindAllString(strings.ToLower(s), -1) {
			if len(w) >= 3 {
				out[w] = struct{}{}
			}
		}
	}
	addFrom(p.Name)
	addFrom(filepath.Base(p.RealPath))
	for _, a := range p.Aliases {
		addFrom(a)
	}
	return out
}

func effectiveHealth(p domain.ProjectInstance, healthMap map[string]domain.ProjectHealthObservation) string {
	if healthMap != nil {
		if obs, ok := healthMap[p.ID]; ok && obs.HealthStatus != "" {
			return obs.HealthStatus
		}
	}
	if p.HealthStatus != "" {
		return p.HealthStatus
	}
	return "unknown"
}

func projectMatchesAnyTag(p domain.ProjectInstance, reqSet map[string]struct{}) bool {
	for _, t := range p.UserTags {
		if _, ok := reqSet[strings.ToLower(t)]; ok {
			return true
		}
	}
	for _, t := range p.DerivedTags {
		if _, ok := reqSet[strings.ToLower(t)]; ok {
			return true
		}
	}
	if _, ok := reqSet[strings.ToLower(p.Kind)]; ok {
		return true
	}
	return false
}

func formatPortfolioReason(count int, requestedTags []string) []string {
	reasons := []string{
		"portfolio request matched " + itoa(count) + " project(s)",
	}
	if len(requestedTags) > 0 {
		reasons = append(reasons, "filter tags: "+strings.Join(requestedTags, ", "))
	}
	return reasons
}

func topCandidates(cands []domain.RouteCandidate, limit int) []domain.RouteCandidate {
	if limit <= 0 || len(cands) == 0 {
		return []domain.RouteCandidate{}
	}
	if len(cands) < limit {
		limit = len(cands)
	}
	out := make([]domain.RouteCandidate, limit)
	copy(out, cands[:limit])
	return out
}

func toLowerSet(items []string) map[string]struct{} {
	set := make(map[string]struct{}, len(items))
	for _, item := range items {
		if t := strings.ToLower(strings.TrimSpace(item)); t != "" {
			set[t] = struct{}{}
		}
	}
	return set
}

func containsString(slice []string, target string) bool {
	for _, s := range slice {
		if s == target {
			return true
		}
	}
	return false
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
