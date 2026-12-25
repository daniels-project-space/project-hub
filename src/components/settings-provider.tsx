"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { api } from "../../convex/_generated/api";

// ── SETTINGS CONTRACT (Pass 1) ───────────────────────────────────────────────
// Exact keys + defaults. Pass 2 reads tempUnit / blurAmountsDefault / nwCurrency.
export const SETTINGS_DEFAULTS = {
  tempUnit: "C" as "C" | "F",
  blurAmountsDefault: false as boolean,
  nwCurrency: "GBP" as "GBP" | "USD",
  accent: "brass" as string, // preset key — see ACCENT_PRESETS below
};

export type SettingsValues = Record<string, unknown>;

// Accent presets → hex. `accent` setting stores the preset KEY; we resolve to
// this hex and write it onto --color-brass so every brass-tinted element recolors
// live. brass hex ≈ the existing oklch(0.78 0.08 65) warm tone (#d4a574 lineage).
export const ACCENT_PRESETS: Record<string, string> = {
  brass: "#d4a574", // default (warm gold)
  amber: "#f59e0b",
  orange: "#f97316",
  red: "#ef4444",
  rose: "#f43f5e",
  pink: "#ec4899",
  fuchsia: "#d946ef",
  violet: "#8b5cf6",
  indigo: "#6366f1",
  blue: "#3b82f6",
  sky: "#0ea5e9",
  cyan: "#06b6d4",
  teal: "#14b8a6",
  emerald: "#34d399",
  lime: "#84cc16",
};

const LS_KEY = "hub-settings";

function readLocal(): SettingsValues {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as SettingsValues) : {};
  } catch {
    return {};
  }
}

function writeLocal(values: SettingsValues) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LS_KEY, JSON.stringify(values));
  } catch {
    /* ignore quota / disabled storage */
  }
}

// Apply the chosen accent preset to the document so the whole app recolors.
function applyAccent(accent: unknown) {
  if (typeof document === "undefined") return;
  const key = typeof accent === "string" ? accent : "brass";
  const hex = ACCENT_PRESETS[key] ?? ACCENT_PRESETS.brass;
  const root = document.documentElement;
  if (key === "brass") {
    // Default → drop the override so the globals.css @theme value wins.
    root.style.removeProperty("--color-brass");
    root.style.removeProperty("--color-brass-dim");
  } else {
    root.style.setProperty("--color-brass", hex);
    // brass-dim is the same accent at low alpha (used for chips/active states).
    root.style.setProperty("--color-brass-dim", `${hex}24`);
  }
}

type SettingsContextValue = {
  values: SettingsValues;
  get: <T>(key: string, fallback: T) => T;
  set: (key: string, value: unknown) => void;
  syncError?: string;
};

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const { data: remote, error: accessError } = useHubQuery(api.settings.all);
  const setRemote = useHubMutation(api.settings.set);
  const [writeError, setWriteError] = useState<string>();

  // The server and the browser's first render must use the same snapshot.
  // Reading localStorage (or applying a fast Convex response) during the first
  // client render reordered the app carousel before hydration had finished.
  const [clientState, setClientState] = useState<{
    ready: boolean;
    local: SettingsValues;
  }>({ ready: false, local: {} });
  const { ready: clientReady, local } = clientState;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only state is intentionally applied after hydration
    setClientState({ ready: true, local: readLocal() });
  }, []);

  // Preserve the existing merge order: defaults < remote < local. The local
  // cache can outlive a write and override a newer remote value, so conflicting
  // device settings need an explicit reconciliation design before release.
  const values = useMemo<SettingsValues>(
    () =>
      clientReady
        ? { ...SETTINGS_DEFAULTS, ...(remote ?? {}), ...local }
        : SETTINGS_DEFAULTS,
    [clientReady, remote, local],
  );

  // Mirror resolved Convex truth into localStorage so the next cold paint is
  // already correct (without clobbering pending local writes we just keep both).
  useEffect(() => {
    if (!clientReady || remote === undefined) return;
    const merged = { ...remote, ...local };
    writeLocal(merged);
  }, [clientReady, remote, local]);

  // Apply accent on load + whenever it changes.
  const accent = values.accent;
  useEffect(() => {
    applyAccent(accent);
  }, [accent]);

  const set = useCallback(
    (key: string, value: unknown) => {
      // 1) optimistic local + localStorage immediately
      setClientState((prev) => {
        const next = { ...prev.local, [key]: value };
        writeLocal({ ...SETTINGS_DEFAULTS, ...(remote ?? {}), ...next });
        return { ready: true, local: next };
      });
      // 2) persist to Convex (fire-and-forget; errors are non-fatal for UI)
      void setRemote({ key, value }).catch(() => {
        setWriteError("A settings change could not be confirmed online. Your choice remains visible here; check the saved value before trying again.");
      });
    },
    [setRemote, remote],
  );

  const get = useCallback(
    <T,>(key: string, fallback: T): T => {
      const v = values[key];
      return (v === undefined ? fallback : v) as T;
    },
    [values],
  );

  const ctx = useMemo<SettingsContextValue>(
    () => ({ values, get, set, syncError: writeError ?? accessError }),
    [values, get, set, writeError, accessError],
  );

  return (
    <SettingsContext.Provider value={ctx}>
      {children}
      {writeError && <div role="alert" className="fixed bottom-4 right-4 z-[100] max-w-sm rounded-lg border border-rose-soft/50 bg-ink-2 p-3 text-sm text-paper shadow-xl">
        <p>{writeError}</p>
        <button type="button" className="mt-2 underline" onClick={() => setWriteError(undefined)}>Dismiss</button>
      </div>}
    </SettingsContext.Provider>
  );
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) {
    throw new Error("useSettings must be used within a SettingsProvider");
  }
  return ctx;
}
