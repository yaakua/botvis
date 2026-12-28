import { describe, expect, it } from "vite-plus/test";
import type { BotFormCard } from "@botvis/contracts";
import {
  buildInitialFormValues,
  extractMessageFormCard,
  formatFormSubmissionForChat,
  normalizeSubmittedValues,
  parseDelimitedText,
  serializeTableToCsv,
  serializeTableToJson,
  stripBotFormSubmissionPayload,
  validateFormValues,
} from "./BotFormCard.logic.ts";

describe("BotFormCard logic (P1-1)", () => {
  const sampleCard: BotFormCard = {
    id: "form-order-import",
    title: "Order Batch Intake",
    description: "Import CSV rows or select existing records",
    fields: [
      { name: "customer", label: "Customer", type: "text", required: true },
      { name: "amount", label: "Amount", type: "number", min: 1, max: 10000, defaultValue: 50 },
      {
        name: "priority",
        label: "Priority",
        type: "select",
        options: [
          { value: "high", label: "High" },
          { value: "normal", label: "Normal" },
        ],
        defaultValue: "normal",
      },
      {
        name: "tags",
        label: "Tags",
        type: "multi_select",
        options: [
          { value: "vip", label: "VIP" },
          { value: "rush", label: "Rush" },
        ],
      },
      { name: "notify", label: "Notify", type: "toggle", defaultValue: true },
      { name: "csv", label: "CSV Import", type: "csv_import" },
      {
        name: "items",
        label: "Existing Rows",
        type: "data_table",
        columns: [
          { key: "sku", label: "SKU" },
          { key: "qty", label: "Qty" },
        ],
        rows: [
          { id: "r1", sku: "SKU-1", qty: 5 },
          { id: "r2", sku: "SKU-2", qty: 12 },
        ],
      },
      {
        name: "export_orders",
        label: "Export",
        type: "export_action",
        exportFormats: ["csv", "json"],
        rows: [{ id: "r1", sku: "SKU-1", qty: 5 }],
      },
    ],
  };

  it("extracts valid formCard metadata and ignores malformed metadata", () => {
    expect(extractMessageFormCard({ formCard: sampleCard })?.id).toBe("form-order-import");
    expect(extractMessageFormCard({ formCard: { title: "No fields", fields: [] } })).toBeNull();
    expect(extractMessageFormCard(undefined)).toBeNull();
  });

  it("initializes defaults, validates required/numeric bounds, and normalizes table selections", () => {
    const init = buildInitialFormValues(sampleCard);
    expect(init.amount).toBe(50);
    expect(init.priority).toBe("normal");
    expect(init.notify).toBe(true);
    expect(init.items).toEqual([]);

    const missingErrors = validateFormValues(sampleCard, { ...init, amount: 0 }, false);
    expect(missingErrors.customer).toContain("required");
    expect(missingErrors.amount).toContain(">= 1");

    const validValues = { ...init, customer: "Acme Corp", amount: "250", items: ["r2"] };
    expect(validateFormValues(sampleCard, validValues, true)).toEqual({});

    // Required data_table rejects normalized empty selection { selectedIds: [] }
    const requiredTableCard = {
      ...sampleCard,
      fields: sampleCard.fields.map((f) => (f.name === "items" ? { ...f, required: true } : f)),
    };
    const emptySelectedErrors = validateFormValues(
      requiredTableCard,
      { ...validValues, items: { selectedIds: [], selectedRows: [] } },
      false,
    );
    expect(emptySelectedErrors.items).toContain("required");
    expect(
      validateFormValues(
        requiredTableCard,
        { ...validValues, items: { selectedIds: ["r2"], selectedRows: [] } },
        false,
      ),
    ).toEqual({});

    const normalized = normalizeSubmittedValues(sampleCard, validValues);
    expect(normalized.amount).toBe(250);
    expect(normalized.items).toEqual({
      selectedIds: ["r2"],
      selectedRows: [{ id: "r2", sku: "SKU-2", qty: 12 }],
    });
    expect("export_orders" in normalized).toBe(false);

    const chatReply = formatFormSubmissionForChat(sampleCard, normalized, true);
    expect(chatReply).toContain("Order Batch Intake");
    expect(chatReply).toContain('"customer": "Acme Corp"');
    expect(stripBotFormSubmissionPayload(chatReply)).toBe(
      [
        "Customer：Acme Corp",
        "Amount：250",
        "Priority：Normal",
        "Notify：是",
        "Existing Rows：SKU-2",
      ].join("\n"),
    );
  });

  it("parses CSV with quoted commas/escaped quotes and TSV files, and serializes CSV/JSON exports", () => {
    const csvInput = 'name,note,amount\n"Acme, Inc.","He said ""ok""",1200\nBeta,Simple,300';
    const parsedCsv = parseDelimitedText(csvInput, "orders.csv");
    expect(parsedCsv.delimiter).toBe(",");
    expect(parsedCsv.headers).toEqual(["name", "note", "amount"]);
    expect(parsedCsv.totalRows).toBe(2);
    expect(parsedCsv.rows[0]).toEqual({
      name: "Acme, Inc.",
      note: 'He said "ok"',
      amount: "1200",
    });

    const tsvInput = "sku\tqty\nA-1\t10\nB-2\t20";
    const parsedTsv = parseDelimitedText(tsvInput, "stock.tsv");
    expect(parsedTsv.delimiter).toBe("\t");
    expect(parsedTsv.rows).toEqual([
      { sku: "A-1", qty: "10" },
      { sku: "B-2", qty: "20" },
    ]);

    const exportedCsv = serializeTableToCsv(
      [
        { key: "name", label: "Name" },
        { key: "note", label: "Note" },
      ],
      [{ name: "Acme, Inc.", note: 'Say "hi"' }],
    );
    expect(exportedCsv).toBe('Name,Note\n"Acme, Inc.","Say ""hi"""');
    expect(JSON.parse(serializeTableToJson([{ id: "1", ok: true }]))).toEqual([
      { id: "1", ok: true },
    ]);
  });
});
