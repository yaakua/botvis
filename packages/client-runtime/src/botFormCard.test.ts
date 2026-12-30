import { describe, expect, it } from "vite-plus/test";
import {
  buildInitialFormValues,
  collectFormAttachments,
  extractMessageFormCard,
  extractSelectedDataTableIds,
  formatFormSubmissionDisplayText,
  formatFormSubmissionForChat,
  formatMcpFormSubmissionForChat,
  normalizeBotFormCard,
  normalizeSubmittedValues,
  parseDelimitedText,
  serializeTableToCsv,
  serializeTableToJson,
  stripBotFormSubmissionPayload,
  stripBotFormFence,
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

  it("keeps recording bytes out of chat and retains the file for attachment upload", () => {
    const card = normalizeBotFormCard({
      title: "Recording",
      fields: [{ type: "file_upload", name: "recording", label: "Video" }],
    })!;
    const file = { name: "sample.mp4", size: 252247, mimeType: "video/mp4" };
    const selected = {
      recording: [{ ...file, dataBase64: "a".repeat(336332), attachment: "device-local" }],
    };
    const bytes = new Uint8Array(600000);
    const picked = new WeakMap([[selected.recording[0]!, bytes]]);
    expect(collectFormAttachments(card, selected, picked)[0]).toBe(bytes);
    expect(collectFormAttachments(card, { recording: [] }, picked)).toEqual([]);
    const normalized = normalizeSubmittedValues(card, selected);
    expect(normalized.recording).toEqual([file]);
    const message = formatFormSubmissionForChat(card, normalized, true);
    expect(message).toContain("sample.mp4");
    expect(message.length).toBeLessThan(1024);
    expect(
      normalizeSubmittedValues(
        { ...card, submitTarget: { mode: "mcp_tool", appSlug: "editor", toolName: "import" } },
        selected,
      ),
    ).toEqual(selected);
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
    const start = "请选择\n```botvis-form\n";
    expect(stripBotFormFence(start + '{"title":', true)).toBe("请选择");
    expect(stripBotFormFence(start + JSON.stringify(deduped) + "\n```", false)).toBe("请选择");
    const invalid = start + "{}\n```";
    expect(stripBotFormFence(invalid, false)).toBe(invalid);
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
    const formattedChat = formatFormSubmissionForChat(card, normalized, false);
    expect(formattedChat).toContain("Channels: Tais");
    expect(formattedChat).toContain("<botvis_form_submission>");
    expect(formattedChat).toContain('"formId": "table-form"');
    expect(stripBotFormSubmissionPayload(formattedChat)).toBe("Channels: Tais");

    const mcpChat = formatMcpFormSubmissionForChat(card, "ops.run", { ok: true }, true, normalized);
    expect(stripBotFormSubmissionPayload(mcpChat)).toBe("Channels：Tais\n执行操作：已调用 ops.run");
    expect(mcpChat).toContain('"target": "ops.run"');
    expect(parseDelimitedText("a,b\n1,2").totalRows).toBe(1);
    expect(serializeTableToCsv([{ key: "a", label: "A" }], [{ a: "1" }])).toBe("A\n1");
    expect(JSON.parse(serializeTableToJson([{ a: 1 }]))).toEqual([{ a: 1 }]);
  });

  it("formats plain-text Q&A for users while embedding structured JSON for AI and stripping legacy blocks", () => {
    const card = normalizeBotFormCard({
      id: "botvis_app_source_hosting_and_sandbox_plan",
      title: "AI 应用源码托管 & 独立验证环境 · 落地确认",
      fields: [
        {
          name: "rolloutScope",
          label: "实施范围与推进方式",
          type: "select",
          options: [
            { value: "two_phase", label: "分两阶段推进" },
            { value: "design_doc_only", label: "仅输出详细技术设计文档（先评审后开发）" },
          ],
        },
        {
          name: "r2Strategy",
          label: "R2 源码与构建包存储策略",
          type: "select",
          options: [
            { value: "shared_bucket_private_prefix", label: "复用现有 R2 桶 + 私有前缀鉴权代理" },
          ],
        },
        {
          name: "freshEnvMcpPolicy",
          label: "「全新环境」中宿主 MCP 的默认策略",
          type: "select",
          options: [
            { value: "toggle_default_on", label: "默认开启复用宿主 MCP，但允许取消勾选（推荐）" },
          ],
        },
        {
          name: "notes",
          label: "补充说明",
          type: "textarea",
        },
      ],
    })!;

    const submitted = normalizeSubmittedValues(card, {
      rolloutScope: "design_doc_only",
      r2Strategy: "shared_bucket_private_prefix",
      freshEnvMcpPolicy: "toggle_default_on",
      notes: "",
    });

    const expectedDisplay = [
      "实施范围与推进方式：仅输出详细技术设计文档（先评审后开发）",
      "R2 源码与构建包存储策略：复用现有 R2 桶 + 私有前缀鉴权代理",
      "「全新环境」中宿主 MCP 的默认策略：默认开启复用宿主 MCP，但允许取消勾选（推荐）",
    ].join("\n");

    expect(formatFormSubmissionDisplayText(card, submitted, true)).toBe(expectedDisplay);

    const aiMessage = formatFormSubmissionForChat(card, submitted, true);
    expect(aiMessage).toContain("<botvis_form_submission>");
    expect(aiMessage).toContain('"rolloutScope": "design_doc_only"');
    expect(aiMessage).toContain('"displayValue": "仅输出详细技术设计文档（先评审后开发）"');
    expect(stripBotFormSubmissionPayload(aiMessage)).toBe(expectedDisplay);

    const legacyJsonMessage = [
      "已提交表单「AI 应用源码托管 & 独立验证环境 · 落地确认」：",
      "```json",
      JSON.stringify(
        {
          formId: "botvis_app_source_hosting_and_sandbox_plan",
          title: "AI 应用源码托管 & 独立验证环境 · 落地确认",
          values: {
            rolloutScope: "design_doc_only",
            r2Strategy: "shared_bucket_private_prefix",
          },
        },
        null,
        2,
      ),
      "```",
    ].join("\n");
    expect(stripBotFormSubmissionPayload(legacyJsonMessage)).toBe(
      "rolloutScope：design_doc_only\nr2Strategy：shared_bucket_private_prefix",
    );
    expect(
      stripBotFormSubmissionPayload("Ordinary message mentioning <botvis_form_submission>"),
    ).toBe("Ordinary message mentioning <botvis_form_submission>");
  });
});
