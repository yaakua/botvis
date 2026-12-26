import { describe, expect, it } from "vite-plus/test";
import { formatOmittedReason } from "./AppDiagnosticReportDialog.tsx";

describe("AppDiagnosticReportDialog helpers", () => {
  it("formats omitted reasons in both languages", () => {
    const tZh = (_en: string, zh: string) => zh;
    const tEn = (en: string, _zh: string) => en;
    expect(formatOmittedReason("logs_not_selected", tZh)).toBe("未勾选日志");
    expect(formatOmittedReason("cookies_redacted", tEn)).toBe("Cookies redacted");
    expect(formatOmittedReason("secret_refs_redacted", tZh)).toBe("已脱敏密钥引用");
  });
});
