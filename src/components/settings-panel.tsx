"use client";

import { useState } from "react";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { Sheet } from "@/components/ui/sheet";
import {
  useSettings,
  ACCENT_PRESETS,
} from "@/components/settings-provider";
import { WIDGET_TYPES } from "@/components/widget-renderer";
import { WIDGET_META } from "@/components/widget-meta";
import { api } from "../../convex/_generated/api";

// Settings drawer. Every control reads from useSettings() and writes via set(),
// which persists to BOTH Convex and localStorage. The accent control recolors
// the app live (SettingsProvider writes --color-brass on change).
export function SettingsPanel({
  open,
  onClose,
  onOpenLayoutEditor,
}: {
  open: boolean;
  onClose: () => void;
  onOpenLayoutEditor?: () => void;
}) {
  const { get, set, syncError } = useSettings();
  const [widgetError, setWidgetError] = useState<string>();

  const tempUnit = get<"C" | "F">("tempUnit", "C");
  const blurAmounts = get<boolean>("blurAmountsDefault", false);
  const nwCurrency = get<"GBP" | "USD">("nwCurrency", "GBP");
  const accent = get<string>("accent", "brass");

  // Widget visibility — reads/writes the SAME `widgets` table dashboard-grid.tsx
  // drives. Only the enabled toggle lives here; drag/resize/add stay in
  // dashboard-grid.tsx's edit mode, reached via "Customize layout…" below.
  const { data: widgets, error: widgetsError } = useHubQuery(api.widgets.list);
  const setWidgetEnabled = useHubMutation(api.widgets.setEnabled);
  const widgetByType = new Map((widgets ?? []).map((w) => [w.type, w]));

  return (
    <Sheet open={open} onClose={onClose} title="Settings" side="right">
      <div className="flex flex-col gap-6">
        {syncError && <p role="alert" className="text-sm text-rose-soft">{syncError}</p>}
        {widgetsError && <p role="alert" className="text-sm text-rose-soft">{widgetsError}</p>}
        {widgetError && <p role="alert" className="text-sm text-rose-soft">{widgetError}</p>}
        {/* 1 — Temperature units */}
        <Row
          label="Temperature units"
          hint="Used by the weather widget."
        >
          <SegmentToggle
            options={[
              { value: "C", label: "°C" },
              { value: "F", label: "°F" },
            ]}
            value={tempUnit}
            onChange={(v) => set("tempUnit", v)}
          />
        </Row>

        {/* 2 — Blur amounts by default */}
        <Row
          label="Blur amounts by default"
          hint="Hide monetary values until revealed."
        >
          <Switch
            checked={blurAmounts}
            onChange={(v) => set("blurAmountsDefault", v)}
            ariaLabel="Blur amounts by default"
          />
        </Row>

        {/* 3 — Net worth currency */}
        <Row
          label="Net worth currency"
          hint="Display currency for wealth totals."
        >
          <SegmentToggle
            options={[
              { value: "GBP", label: "GBP" },
              { value: "USD", label: "USD" },
            ]}
            value={nwCurrency}
            onChange={(v) => set("nwCurrency", v)}
          />
        </Row>

        {/* 4 — Accent color (LIVE) */}
        <Row
          label="Accent color"
          hint="Recolors the interface instantly."
        >
          <div className="flex max-w-[176px] flex-wrap items-center justify-end gap-2">
            {Object.entries(ACCENT_PRESETS).map(([key, hex]) => {
              const active = accent === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-label={`accent ${key}`}
                  aria-pressed={active}
                  onClick={() => set("accent", key)}
                  className={`w-6 h-6 rounded-full transition-transform ${
                    active
                      ? "ring-2 ring-offset-2 ring-offset-ink scale-110"
                      : "hover:scale-105 ring-1 ring-rule-soft/60"
                  }`}
                  style={{
                    background: hex,
                    ...(active ? { boxShadow: `0 0 0 2px ${hex}` } : {}),
                  }}
                />
              );
            })}
          </div>
        </Row>

        {/* 5 — Widgets */}
        <div className="flex flex-col gap-3 border-t border-rule-soft/40 pt-5">
          <span className="font-mono text-[10px] uppercase tracking-[0.22em] text-paper-faint">
            Widgets
          </span>
          <div className="flex flex-col gap-3">
            {WIDGET_TYPES.map((type) => {
              const row = widgetByType.get(type);
              const label = WIDGET_META[type]?.label ?? type;
              return (
                <Row key={type} label={label}>
                  <Switch
                    checked={row ? row.enabled : true}
                    onChange={(v) => {
                      if (!row) return;
                      setWidgetError(undefined);
                      void setWidgetEnabled({ id: row._id, enabled: v }).catch(() => setWidgetError("The widget change could not be confirmed. Check the layout before trying again."));
                    }}
                    ariaLabel={`Show ${label} widget`}
                  />
                </Row>
              );
            })}
          </div>
          <button
            type="button"
            data-jarvis-id="control:settings-customize-layout"
            data-jarvis-label="Customize dashboard layout"
            data-jarvis-source="src/components/settings-panel.tsx"
            onClick={() => {
              onOpenLayoutEditor?.();
              onClose();
            }}
            className="group flex items-center justify-between gap-3 rounded-md border border-rule-soft/60 bg-paper/[0.025] hover:bg-paper/[0.05] hover:border-paper/[0.14] transition-colors px-3 py-2.5"
          >
            <span className="flex flex-col leading-tight text-left">
              <span className="font-sans text-[13px] text-paper">
                Customize layout…
              </span>
              <span className="font-mono text-[10px] text-paper-faint mt-0.5">
                Drag, resize, add or remove widgets
              </span>
            </span>
            <span className="font-mono text-[11px] text-paper-faint group-hover:text-paper transition-colors">
              ↗
            </span>
          </button>
        </div>

        {/* 6 — Resources */}
        <div className="flex flex-col gap-2 border-t border-rule-soft/40 pt-5">
          <span className="font-mono text-[10px] uppercase tracking-[0.22em] text-paper-faint">
            Resources
          </span>
          <a
            href="/handbook.pdf"
            target="_blank"
            rel="noopener noreferrer"
            className="group flex items-center justify-between gap-3 rounded-md border border-rule-soft/60 bg-paper/[0.025] hover:bg-paper/[0.05] hover:border-paper/[0.14] transition-colors px-3 py-2.5"
          >
            <span className="flex flex-col leading-tight">
              <span className="font-sans text-[13px] text-paper">
                Project Handbook
              </span>
              <span className="font-mono text-[10px] text-paper-faint mt-0.5">
                Project infrastructure · PDF
              </span>
            </span>
            <span className="font-mono text-[11px] text-paper-faint group-hover:text-paper transition-colors">
              ↗
            </span>
          </a>
        </div>
      </div>
    </Sheet>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex flex-col">
        <span className="font-sans text-[13px] text-paper">{label}</span>
        {hint && (
          <span className="font-mono text-[10px] text-paper-faint mt-0.5">
            {hint}
          </span>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function SegmentToggle<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-md border border-rule-soft/60 bg-ink-2/40 p-0.5">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={`px-2.5 py-1 rounded font-mono text-[11px] uppercase tracking-[0.12em] transition-colors ${
              active
                ? "bg-brass-dim text-brass"
                : "text-paper-faint hover:text-paper"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function Switch({
  checked,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={() => onChange(!checked)}
      className={`relative w-10 h-5 rounded-full transition-colors ${
        checked ? "bg-brass/70" : "bg-ink-3/80 border border-rule-soft/60"
      }`}
    >
      <span
        className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-paper transition-transform ${
          checked ? "translate-x-5" : "translate-x-0"
        }`}
      />
    </button>
  );
}
