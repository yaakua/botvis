import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { BotvisBrandCharacter } from "~/components/bot-character-configurable/BotvisBrandCharacter";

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
    expect(html).toContain('data-detail="regular"');
    expect(html).toContain('viewBox="0 0 128 128"');
    expect(html).toContain("cbc-shadow");
    expect(html).toContain("cbc-pose");
    expect(html).toContain("cbc-eyes");
    expect(html).toContain("cbc-blink");
    expect(html).toContain("cbc-brand-visor");
    expect(html).toContain("cbc-brand-dot");
    expect(html).toContain("cbc-brand-pill");
    expect(html).toContain("cbc-laptop");
  });

  it("frames the body tightly at compact sizes", () => {
    const html = renderToStaticMarkup(
      <BotvisBrandCharacter state="idle" size={24} decorative />,
    );
    expect(html).toContain('data-detail="compact"');
    expect(html).toContain('viewBox="0 10 128 128"');
  });
});
