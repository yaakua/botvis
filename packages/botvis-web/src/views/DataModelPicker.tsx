import { useEffect, useState } from "react";
import type { DataBindings, DataModel, DataSpace } from "@botvis/contracts";
import { Button } from "~/components/ui/button";
import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";

export interface DataApproval {
  acceptedDataModels: DataModel[];
  dataBindings: DataBindings;
}

type Change = {
  modelId: string;
  tableName: string;
  action: string;
  additions: { name: string }[];
  expanded: { name: string }[];
};
const control = "min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm";
export function DataModelPicker({
  models,
  onChange,
}: {
  models: DataModel[];
  onChange: (approval: DataApproval | null) => void;
}) {
  const t = useBotvisText();
  const api = useBotvisApi();
  const [spaces, setSpaces] = useState<DataSpace[]>([]);
  const [bindings, setBindings] = useState<DataBindings>(() =>
    Object.fromEntries(models.map((m) => [m.id, { spaceId: "hub" }])),
  );
  const [plan, setPlan] = useState<Change[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the destination catalog from this environment
  useEffect(() => {
    let active = true;
    void api.callDataHub("list_spaces", {}).then(
      (result) => {
        if (active) setSpaces((result as { spaces: DataSpace[] }).spaces);
      },
      (err) => {
        if (active) setError(String(err));
      },
    );
    return () => {
      active = false;
    };
  }, [api]);
  function choose(id: string, binding: DataBindings[string]) {
    setBindings({ ...bindings, [id]: binding });
    setApproved(false);
    onChange(null);
    setPlan(undefined);
    setError("");
  }
  async function preview() {
    setBusy(true);
    try {
      const result = (await api.callDataHub("preview_models", { models, bindings })) as {
        plan: Change[];
      };
      setPlan(result.plan);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="workspace-card space-y-3 p-5 text-sm">
      <h3 className="font-semibold">{t("Data Hub access", "数据中心授权")}</h3>
      <p className="text-xs text-muted-foreground">
        {t(
          "Only the primary Bot gets access to the selected tables. Uninstalling keeps your data.",
          "仅主 Bot 获得所选表的权限。卸载后保留数据。",
        )}
      </p>
      {models.map((model) => {
        const binding = bindings[model.id]!;
        const space =
          "spaceId" in binding ? spaces.find((s) => s.id === binding.spaceId) : undefined;
        const table =
          "tableId" in binding
            ? space?.tables.find((tab) => tab.id === binding.tableId)
            : undefined;
        return (
          <fieldset
            key={model.id}
            disabled={busy}
            className="space-y-2 rounded-lg border border-border p-3"
          >
            <legend className="px-1 font-medium">
              {model.name} ·{" "}
              {model.access === "write" ? t("Read and write", "读写") : t("Read only", "只读")}
            </legend>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label={t("Destination space", "目标空间")}
                className={control}
                value={space?.id ?? ""}
                onChange={(e) =>
                  choose(
                    model.id,
                    e.target.value ? { spaceId: e.target.value } : { newSpaceName: model.name },
                  )
                }
              >
                {spaces.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
                <option value="">{t("Create a separate space", "新建独立空间")}</option>
              </select>
              {"newSpaceName" in binding ? (
                <input
                  aria-label={t("Space name", "空间名称")}
                  className={control}
                  value={binding.newSpaceName}
                  onChange={(e) => choose(model.id, { newSpaceName: e.target.value })}
                />
              ) : (
                <select
                  className={control}
                  aria-label={t("Destination table", "目标表")}
                  value={binding.tableId ?? ""}
                  onChange={(e) =>
                    choose(model.id, {
                      spaceId: binding.spaceId,
                      ...(e.target.value ? { tableId: e.target.value } : {}),
                    })
                  }
                >
                  <option value="">{t("Create table", "新建表")}</option>
                  {space?.tables
                    .filter((tab) => !tab.system || model.access !== "write")
                    .map((tab) => (
                      <option key={tab.id} value={tab.id}>
                        {tab.name}
                      </option>
                    ))}
                </select>
              )}
            </div>
            {model.fields.map((field) => (
              <label key={field.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span>
                  {field.name}
                  {field.required ? " *" : ""}
                </span>
                <span className="text-muted-foreground">
                  {field.type} {field.options?.join(" / ")}
                </span>
                {table && "spaceId" in binding ? (
                  <select
                    className={control}
                    value={binding.fieldMap?.[field.id] ?? field.id}
                    onChange={(e) =>
                      choose(model.id, {
                        ...binding,
                        fieldMap: { ...binding.fieldMap, [field.id]: e.target.value },
                      })
                    }
                  >
                    {!table.fields.some((f) => f.id === field.id) ? (
                      <option value={field.id}>{t("Add field", "新增字段")}</option>
                    ) : null}
                    {table.fields
                      .filter((f) => f.type === field.type || f.id === field.id)
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                  </select>
                ) : null}
              </label>
            ))}
          </fieldset>
        );
      })}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {plan ? (
        <>
          {plan.map((p) => (
            <p key={p.modelId}>
              {p.action === "bind"
                ? t("Bind", "绑定")
                : p.action === "create_table"
                  ? t("Create", "新建")
                  : t("Extend", "扩展")}{" "}
              · {p.tableName} {[...p.additions, ...p.expanded].map((f) => f.name).join(" / ")}
            </p>
          ))}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={approved}
              onChange={(e) => {
                setApproved(e.target.checked);
                onChange(
                  e.target.checked ? { acceptedDataModels: models, dataBindings: bindings } : null,
                );
              }}
            />
            {t("Allow these changes and table permissions", "同意以上表结构变更和访问权限")}
          </label>
        </>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !spaces.length}
          onClick={() => void preview()}
        >
          {t("Preview changes", "预览变更")}
        </Button>
      )}
    </section>
  );
}
