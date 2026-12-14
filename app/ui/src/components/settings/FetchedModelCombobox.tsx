import { useEffect, useRef, useState } from "react";
import type { FetchedModel } from "../../bridge";
import { useT } from "../../i18n";

/** Filterable chip picker for fetched /models rows; already configured ids are disabled. */
export function FetchedModelCombobox(props: { models: FetchedModel[]; value: string[]; existingModelIds: string[]; onChange: (value: string[]) => void }) {
  const [filter, setFilter] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const t = useT();
  const existing = new Set(props.existingModelIds);
  const selected = new Set(props.value);
  const normalized = filter.trim().toLowerCase();
  const visible = normalized ? props.models.filter((model) => [model.id, model.name].filter(Boolean).some((text) => text!.toLowerCase().includes(normalized))) : props.models;
  const selectable = visible.filter((model) => !existing.has(model.id));
  const allVisibleSelected = selectable.length > 0 && selectable.every((model) => selected.has(model.id));

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const toggle = (id: string) => {
    if (existing.has(id)) return;
    const next = new Set(props.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    props.onChange([...next]);
  };

  return (
    <div className="pv-fetch-picker">
      <div className="pv-fetch-toolbar">
        <input ref={inputRef} value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t("搜索模型 ID 或名称")} />
        <button
          type="button"
          className="btn"
          disabled={selectable.length === 0}
          onClick={() => {
            const visibleIds = selectable.map((model) => model.id);
            props.onChange(allVisibleSelected ? props.value.filter((id) => !visibleIds.includes(id)) : [...new Set([...props.value, ...visibleIds])]);
          }}
        >
          {allVisibleSelected ? t("取消全选") : t("全选")}
        </button>
      </div>
      <div className="pv-muted-text">
        {t("已选")} {props.value.length} / {props.models.length}
      </div>
      <div className="pv-chip-list">
        {visible.map((model) => {
          const isSelected = selected.has(model.id);
          const configured = existing.has(model.id);
          return (
            <button key={model.id} type="button" className={`pv-chip${isSelected ? " selected" : ""}${configured ? " configured" : ""}`} disabled={configured} aria-pressed={isSelected} onClick={() => toggle(model.id)}>
              <span className="pv-chip-name">{model.name ?? model.id}</span>
              {model.name && model.name !== model.id ? <span className="pv-chip-id">{model.id}</span> : null}
              {configured ? <span className="pv-chip-badge">{t("已配置")}</span> : isSelected ? <span className="pv-chip-badge">✓</span> : null}
            </button>
          );
        })}
        {visible.length === 0 ? <div className="pv-empty-inline">{t("没有匹配的模型")}</div> : null}
      </div>
    </div>
  );
}
