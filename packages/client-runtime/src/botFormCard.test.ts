import { describe, expect, it } from "vite-plus/test";
import {
  buildInitialFormValues,
  extractMessageFormCard,
  extractSelectedDataTableIds,
  formatFormSubmissionForChat,
  formatMcpFormSubmissionForChat,
  normalizeBotFormCard,
  normalizeSubmittedValues,
  parseDelimitedText,
  serializeTableToCsv,
  serializeTableToJson,
  validateFormValues,
} from "./botFormCard.ts";

describe("botFormCard shared logic", () => {
  it("normalizes options, presets, submitTarget, and submitted state", () => {
    const card = normalizeBotFormCard({
      id: "yt-auth-form",
      title: "YouTube 频道授权方案",
      description: "选择全矩阵统一授权或按频道单独确认",
      presets: [
        {
          id: "all-5",
          label: "全矩阵5频道统一授权",
          description: "一键开启全部5个频道",
          values: { mode: "all_5", sync_memory: true },
        },
      ],
      fields: [
        {
          name: "mode",
          label: "授权方案",
          type: "select",
          required: true,
          options: [
            { value: "all_5", label: "全矩阵5频道统一授权", description: "推荐" },
            "manual_each",
          ],
        },
        {
          name: "sync_memory",
          label: "同步写入规则记忆",
          type: "toggle",
          defaultValue: true,
        },
      ],
      submitTarget: {
        mode: "mcp_tool",
        appSlug: "yt-ops",
        toolName: "apply_auth",
        alsoNotifyChat: true,
      },
      submitted: true,
      submittedAt: "2026-12-26T07:20:00.000Z",
      submittedValues: { mode: "all_5", sync_memory: true },
      submissionSummary: "Invoked yt-ops.apply_auth",
    });

    expect(card).not.toBeNull();
    expect(card?.id).toBe("yt-auth-form");
    expect(card?.presets).toHaveLength(1);
    expect(card?.fields[0]?.options).toEqual([
      { value: "all_5", label: "全矩阵5频道统一授权", description: "推荐" },
      { value: "manual_each", label: "manual_each" },
    ]);
    expect(card?.submitTarget).toEqual({
      mode: "mcp_tool",
      appSlug: "yt-ops",
      toolName: "apply_auth",
      alsoNotifyChat: true,
    });
    expect(card?.submitted).toBe(true);
    expect(card?.submittedValues).toEqual({ mode: "all_5", sync_memory: true });
    expect(card?.submissionSummary).toBe("Invoked yt-ops.apply_auth");
  });

  it("rejects malformed cards and deduplicates field names", () => {
    expect(normalizeBotFormCard(null)).toBeNull();
    expect(normalizeBotFormCard({ title: "", fields: [{ name: "a", type: "text" }] })).toBeNull();
    expect(normalizeBotFormCard({ title: "Empty", fields: [] })).toBeNull();

    const deduped = extractMessageFormCard({
      formCard: {
        title: "Deduped",
        fields: [
          { name: "channel", label: "Channel 1", type: "text" },
          { name: "channel", label: "Channel 2", type: "text" },
        ],
      },
    });
    expect(deduped?.fields).toHaveLength(1);
    expect(deduped?.fields[0]?.label).toBe("Channel 1");
  });

  it("handles submitted data_table values, validation, and chat formatting", () => {
    const card = normalizeBotFormCard({
      id: "table-form",
      title: "Select Channels",
      fields: [
        {
          name: "channels",
          label: "Channels",
          type: "data_table",
          required: true,
          columns: ["name"],
          rows: [
            { id: 1, name: "Freddy" },
            { id: 2, name: "Tais" },
          ],
        },
      ],
    })!;

    expect(extractSelectedDataTableIds(["1", "2"])).toEqual(["1", "2"]);
    expect(extractSelectedDataTableIds({ selectedIds: ["2"], selectedRows: [] })).toEqual(["2"]);
    expect(validateFormValues(card, buildInitialFormValues(card), true).channels).toContain(
      "Channels",
    );

    const normalized = normalizeSubmittedValues(card, { channels: ["2"] });
    expect(normalized).toEqual({
      channels: {
        selectedIds: ["2"],
        selectedRows: [{ id: "2", name: "Tais" }],
      },
    });
    expect(formatFormSubmissionForChat(card, normalized, false)).toContain(
      'Submitted form "Select Channels":',
    );
    expect(formatMcpFormSubmissionForChat(card, "ops.run", { ok: true }, true)).toContain(
      "已通过表单「Select Channels」调用 ops.run：",
    );
    expect(parseDelimitedText("a,b\n1,2").totalRows).toBe(1);
    expect(serializeTableToCsv([{ key: "a", label: "A" }], [{ a: "1" }])).toBe("A\n1");
    expect(JSON.parse(serializeTableToJson([{ a: 1 }]))).toEqual([{ a: 1 }]);
  });
});
