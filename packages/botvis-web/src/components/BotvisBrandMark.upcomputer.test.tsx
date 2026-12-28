import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveBotLiveMotion,
  resolveBotMotionStyle,
} from "~/components/bot-character-configurable/BotStatusProps";
import { BotvisBrandCharacter } from "~/components/bot-character-configurable/BotvisBrandCharacter";

import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { BotvisBrandMark } from "./BotvisBrandMark.tsx";

describe("BotvisBrandMark", () => {
  it("renders static state by default with the companion dot and signal pill", () => {
    const html = renderToStaticMarkup(<BotvisBrandMark />);
    expect(html).toContain('data-running="false"');
    expect(html).toContain('data-visible-animation=""');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role="img"');
    expect(html).toContain("botvis-companion-mark");
    expect(html).toContain("botvis-companion-dot");
    expect(html).toContain("botvis-companion-pill");
    expect(html).toContain("size-5");
  });

  it("marks the icon running and exposes accessible role and title when provided", () => {
    const html = renderToStaticMarkup(
      <BotvisBrandMark running size="lg" title="Botvis active" className="custom-mark" />,
    );
    expect(html).toContain('data-running="true"');
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Botvis active"');
    expect(html).toContain("<title>Botvis active</title>");
    expect(html).not.toContain('aria-hidden="true"');
    expect(html).toContain("size-8");
    expect(html).toContain("custom-mark");
  });
});

describe("BotvisBrandCharacter", () => {
  it("renders the Botvis icon geometry inside the animated cbc stage with status props", () => {
    const html = renderToStaticMarkup(
      <BotvisBrandCharacter state="working" size={44} decorative />,
    );
    expect(html).toContain('class="cbc cbc-brand"');
    expect(html).toContain('data-brand="botvis"');
    expect(html).toContain('data-state="working"');
    expect(html).toContain('data-live="working"');
    expect(html).toContain('data-detail="regular"');
    expect(html).toContain('viewBox="0 0 128 128"');
    expect(html).toContain("cbc-shadow");
    expect(html).toContain("cbc-pose");
    expect(html).toContain("cbc-eyes");
    expect(html).toContain("cbc-gaze");
    expect(html).toContain("cbc-blink");
    expect(html).toContain("cbc-brand-visor");
    expect(html).toContain("cbc-brand-dot");
    expect(html).toContain("cbc-brand-pill");
    expect(html).toContain("cbc-laptop");
  });

  it("frames the body tightly at compact sizes", () => {
    const html = renderToStaticMarkup(<BotvisBrandCharacter state="idle" size={24} decorative />);
    expect(html).toContain('data-detail="compact"');
    expect(html).toContain('viewBox="0 10 128 128"');
    expect(html).not.toContain("data-live=");
  });

  it("activates live eye motion for focused and working bots with per-bot phase offsets", () => {
    expect(resolveBotLiveMotion("idle", false)).toBeUndefined();
    expect(resolveBotLiveMotion("idle", true)).toBe("active");
    expect(resolveBotLiveMotion("waiting", true)).toBe("active");
    expect(resolveBotLiveMotion("working", false)).toBe("working");
    expect(resolveBotLiveMotion("working", true)).toBe("working");

    expect(resolveBotMotionStyle("bot-a", undefined)).toBeUndefined();
    const activeStyle = resolveBotMotionStyle("bot-a", "active") as Record<string, string>;
    expect(activeStyle["--cbc-delay-gaze"]).toBe("0s");
    const workingA = resolveBotMotionStyle("bot-a", "working") as Record<string, string>;
    const workingB = resolveBotMotionStyle("bot-b", "working") as Record<string, string>;
    expect(workingA["--cbc-delay-gaze"]).not.toBe(workingB["--cbc-delay-gaze"]);

    const focusedHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar="cloud:coral"
        botId="bot-monitor"
        state="idle"
        active
        size={32}
        decorative
      />,
    );
    expect(focusedHtml).toContain('data-live="active"');
    expect(focusedHtml).toContain("cbc-gaze");
    expect(focusedHtml).toContain("--cbc-delay-gaze:0s");

    const runningHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar="cloud:coral"
        botId="bot-monitor"
        state="working"
        size={32}
        decorative
      />,
    );
    expect(runningHtml).toContain('data-live="working"');
    expect(runningHtml).toContain("cbc-gaze");

    const idleHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar="cloud:coral"
        botId="bot-monitor"
        state="idle"
        size={32}
        decorative
      />,
    );
    expect(idleHtml).not.toContain("data-live=");
  });

  it("renders custom uploaded avatars with image markup, live motion, and status overlays", () => {
    const customSrc =
      "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

    const workingHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar={customSrc}
        botId="bot-custom"
        state="working"
        active
        size={48}
        decorative
      />,
    );
    expect(workingHtml).toContain('data-custom="true"');
    expect(workingHtml).toContain('data-state="working"');
    expect(workingHtml).toContain('data-live="working"');
    expect(workingHtml).toContain(`src="${customSrc}"`);
    expect(workingHtml).toContain("cbc-laptop");

    const idleHtml = renderToStaticMarkup(
      <BotvisBotAvatar avatar={customSrc} botId="bot-custom" state="idle" size={32} decorative />,
    );
    expect(idleHtml).toContain('data-custom="true"');
    expect(idleHtml).not.toContain("cbc-laptop");
  });

  it("renders the bottom-right Store badge only for Store-installed AI Apps and never for local or default Botvis Bots", () => {
    const storeAppHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar="star:teal"
        botId="bot-store-app"
        state="idle"
        size={40}
        storeApp
        storeBadgeLabel="AI App (from Store)"
        decorative
      />,
    );
    expect(storeAppHtml).toContain("data-botvis-store-app-badge");
    expect(storeAppHtml).toContain('aria-label="AI App (from Store)"');

    const localBotHtml = renderToStaticMarkup(
      <BotvisBotAvatar avatar="star:teal" botId="bot-local" state="idle" size={40} decorative />,
    );
    expect(localBotHtml).not.toContain("data-botvis-store-app-badge");

    const builtInBrandHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar="brand:botvis"
        botId="bot-default"
        state="idle"
        size={40}
        storeApp
        decorative
      />,
    );
    expect(builtInBrandHtml).not.toContain("data-botvis-store-app-badge");
    expect(builtInBrandHtml).not.toContain("data-botvis-dev-app-badge");
  });

  it("renders the high-contrast amber DEV badge for devApp and lets it take precedence over storeApp", () => {
    const devHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar="star:teal"
        botId="dev_demo_main"
        state="idle"
        size={40}
        devApp
        storeApp
        devBadgeLabel="DEV build"
        decorative
      />,
    );
    expect(devHtml).toContain("data-botvis-dev-app-badge");
    expect(devHtml).toContain("bg-amber-500");
    expect(devHtml).toContain(">DEV</span>");
    expect(devHtml).toContain('aria-label="DEV build"');
    expect(devHtml).not.toContain("data-botvis-store-app-badge");

    const compactDevHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar="star:teal"
        botId="dev_demo_main"
        state="idle"
        size={20}
        devApp
        storeApp
        decorative
      />,
    );
    expect(compactDevHtml).toContain("data-botvis-dev-app-badge");
    expect(compactDevHtml).toContain(">D</span>");
    expect(compactDevHtml).not.toContain("data-botvis-store-app-badge");

    const storeOnlyHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar="star:teal"
        botId="store_demo_main"
        state="idle"
        size={40}
        storeApp
        decorative
      />,
    );
    expect(storeOnlyHtml).toContain("data-botvis-store-app-badge");
    expect(storeOnlyHtml).not.toContain("data-botvis-dev-app-badge");

    const builtInBrandDevHtml = renderToStaticMarkup(
      <BotvisBotAvatar
        avatar="brand:botvis"
        botId="bot-default"
        state="idle"
        size={40}
        devApp
        decorative
      />,
    );
    expect(builtInBrandDevHtml).not.toContain("data-botvis-dev-app-badge");
  });
});
