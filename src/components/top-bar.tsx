"use client";

import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useHubQuery } from "@/lib/hub-react";
import { LayoutGrid, Settings, Bell, Search, KeyRound } from "lucide-react";
import { cn } from "@/lib/utils";
import { api } from "../../convex/_generated/api";
import { APPS, type AppEntry } from "@/lib/apps";
import { getAppIcon } from "@/lib/app-icons";
import { useTodos } from "@/lib/todos-client";
import { SettingsPanel } from "@/components/settings-panel";
import {
  buildSearchIndex,
  filterResults,
  groupResults,
  navigateToResult,
  type SearchResult,
} from "@/lib/search";

const DASHBOARD_LINKS: Array<{ label: string; href: string }> = [
  { label: "github", href: "https://github.com/orgs/daniels-project-space/repositories" },
  { label: "vercel", href: "https://vercel.com/danielmabro-news-projects" },
  { label: "convex", href: "https://dashboard.convex.dev/t/Daniels-Project-Space" },
  { label: "trigger", href: "https://cloud.trigger.dev/orgs/daniels-project-space-be0b/projects" },
  { label: "r2", href: "https://dash.cloudflare.com/64d5a03b934b831bb62fec6893871fd8/r2/default/buckets" },
];

export function TopBar({
  onOpenLayoutEditor,
}: {
  onOpenLayoutEditor?: () => void;
} = {}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [appsOpen, setAppsOpen] = useState(false);

  return (
    <header
      className="border-b border-rule-soft/60 sticky top-0 z-20 backdrop-blur-xl bg-ink/75"
      data-jarvis-id="navigation:top-bar"
      data-jarvis-label="Project Hub top navigation"
      data-jarvis-source="src/components/top-bar.tsx"
      data-jarvis-editable
    >
      <div className="max-w-[1440px] mx-auto px-6 lg:px-10 h-14 flex items-center gap-4">
        {/* Brand */}
        <Link href="/" className="flex items-center gap-2 shrink-0">
          <span
            className="w-6 h-6 rounded-md grid place-items-center text-brass"
            style={{
              background:
                "linear-gradient(160deg, oklch(0.23 0.006 245 / 0.95), oklch(0.18 0.006 245 / 0.9))",
              border: "1px solid oklch(0.32 0.006 245 / 0.7)",
              boxShadow: "inset 0 1px 0 oklch(1 0 0 / 0.06)",
            }}
          >
            <svg
              viewBox="0 0 24 24"
              className="w-3.5 h-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 2L2 7l10 5 10-5-10-5z" />
              <path d="M2 17l10 5 10-5M2 12l10 5 10-5" />
            </svg>
          </span>
          <span className="font-display text-[15px] tracking-tight text-paper">
            Project Hub
          </span>
        </Link>

        {/* Search */}
        <SiteSearch />

        {/* Dashboard links cluster */}
        <nav className="hidden lg:flex items-center gap-2 text-paper-faint">
          {DASHBOARD_LINKS.map((d, i) => (
            <span key={d.label} className="flex items-center gap-2">
              {i > 0 && <span className="text-paper-faint/30">·</span>}
              <a
                href={d.href}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-[10px] uppercase tracking-[0.2em] hover:text-brass transition-colors"
              >
                {d.label}
              </a>
            </span>
          ))}
        </nav>

        <div className="flex-1" />

        {/* Right cluster */}
        <div className="flex items-center gap-1.5">
          <Link
            href="/vault"
            aria-label="Open vault control"
            title="Vault control"
            className="w-8 h-8 grid place-items-center rounded-md text-paper-dim hover:text-brass hover:bg-brass/[0.08] transition-colors"
          >
            <KeyRound className="w-3.5 h-3.5" />
          </Link>
          <div className="relative">
            <BarBtn
              icon={<LayoutGrid className="w-3.5 h-3.5" />}
              label="Apps"
              jarvisId="control:apps"
              onClick={() => setAppsOpen((v) => !v)}
              active={appsOpen}
            />
            <AppsMenu open={appsOpen} onClose={() => setAppsOpen(false)} />
          </div>
          <BarIconBtn
            aria-label="Settings"
            data-jarvis-id="control:settings"
            data-jarvis-source="src/components/top-bar.tsx"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings className="w-4 h-4" />
          </BarIconBtn>
          <BarIconBtn aria-label="Notifications">
            <Bell className="w-4 h-4" />
          </BarIconBtn>
          <a
            href="https://aria.example"
            target="_blank"
            rel="noreferrer"
            aria-label="Open ARIA"
            className="hidden lg:flex items-center gap-1 h-7 pl-0.5 pr-2 rounded-full border border-brass/30 bg-brass/[0.06] hover:bg-brass/[0.12] transition-colors"
          >
            <span className="w-5 h-5 rounded-full bg-brass/20 border border-brass/40 grid place-items-center font-display italic text-brass text-[10px]">
              A
            </span>
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-soft pulse-dot" />
          </a>
        </div>
      </div>

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onOpenLayoutEditor={onOpenLayoutEditor}
      />
    </header>
  );
}

// ── Site search ──────────────────────────────────────────────────────────────
function SiteSearch() {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  const { data: projects, error: projectsError } = useHubQuery(api.projects.list);
  const { data: notes, error: notesError } = useHubQuery(api.notes.list);
  const { todos, access: todosAccess } = useTodos();
  const { data: events, error: eventsError } = useHubQuery(api.events.list);
  const { data: hunts, error: huntsError } = useHubQuery(api.hunts.list);
  const { data: alerts, error: alertsError } = useHubQuery(api.alerts.list);
  const privateError = projectsError || notesError || eventsError || huntsError || alertsError ||
    (todosAccess === "unauthorized" ? "Vault sign-in required." : todosAccess === "error" ? "Some Hub data could not be loaded." : undefined);
  const privateLoading = !privateError && (projects === undefined || notes === undefined || events === undefined || hunts === undefined || alerts === undefined || todosAccess === "loading");

  // Debounce input ~120ms.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 120);
    return () => clearTimeout(t);
  }, [q]);

  const index = useMemo(
    () =>
      buildSearchIndex({
        projects: privateError ? undefined : projects as never,
        notes: privateError ? undefined : notes as never,
        todos: privateError || privateLoading || todosAccess !== "ready" ? undefined : todos as never,
        events: privateError ? undefined : events as never,
        hunts: privateError ? undefined : hunts as never,
        alerts: privateError ? undefined : alerts as never,
      }),
    [projects, notes, todos, events, hunts, alerts, privateError, privateLoading, todosAccess],
  );

  const results = useMemo(
    () => filterResults(index, debounced).slice(0, 30),
    [index, debounced],
  );
  const grouped = useMemo(() => groupResults(results), [results]);

  // Flat list (group order) for keyboard navigation.
  const flat = useMemo(() => grouped.flatMap(([, rs]) => rs), [grouped]);

  // Clamp the highlight into range at render time (avoids a setState-in-effect):
  // when the result set shrinks/changes, fall back to the first item.
  const activeIndex = flat.length === 0 ? -1 : Math.min(active, flat.length - 1);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const choose = (r: SearchResult) => {
    navigateToResult(r);
    setOpen(false);
    setQ("");
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!open || flat.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (Math.max(0, i) + 1) % flat.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (Math.max(0, i) - 1 + flat.length) % flat.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = flat[activeIndex];
      if (r) choose(r);
    }
  };

  const showDropdown = open && debounced.trim().length > 0;

  return (
    <div ref={wrapRef} className="relative hidden md:block">
      <label className="flex w-[200px] items-center gap-2 px-3 h-8 rounded-md bg-ink-2/60 border border-rule-soft/60 focus-within:border-brass/40 transition-colors">
        <Search className="w-3.5 h-3.5 text-paper-faint" />
        <input
          type="text"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => q && setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Search..."
          className="bg-transparent text-[12px] text-paper placeholder:text-paper-faint outline-none w-full"
        />
      </label>

      {showDropdown && (
        <div className="absolute left-0 top-[calc(100%+6px)] w-[340px] max-h-[60vh] overflow-y-auto no-scrollbar rounded-md border border-rule-soft/70 bg-ink-2/95 backdrop-blur-xl shadow-2xl z-50">
          {privateError && <p role="alert" className="px-3 py-2 text-xs text-paper-faint">{privateError} <a className="underline" href="/vault">Open vault</a></p>}
          {privateLoading && <p className="px-3 py-2 text-xs text-paper-faint">Loading private search data…</p>}
          {results.length === 0 ? (
            <div className="px-3 py-4 font-mono text-[11px] text-paper-faint text-center">
              {privateError || privateLoading ? "No available results" : "No results"}
            </div>
          ) : (
            grouped.map(([kind, rs]) => (
              <div key={kind} className="py-1">
                <div className="px-3 py-1 font-mono text-[9px] uppercase tracking-[0.22em] text-paper-faint/70">
                  {kind}
                </div>
                {rs.map((r) => {
                  const idx = flat.indexOf(r);
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onMouseEnter={() => setActive(idx)}
                      onClick={() => choose(r)}
                      className={cn(
                        "w-full flex items-center justify-between gap-3 px-3 py-1.5 text-left transition-colors",
                        isActive ? "bg-brass-dim" : "hover:bg-paper/[0.04]",
                      )}
                    >
                      <span
                        className={cn(
                          "text-[12px] truncate",
                          isActive ? "text-brass" : "text-paper",
                        )}
                      >
                        {r.title}
                      </span>
                      {r.sub && (
                        <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-paper-faint shrink-0">
                          {r.sub}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ── Apps dropdown ────────────────────────────────────────────────────────────
function AppsMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const groups: Array<{ label: string; apps: AppEntry[] }> = useMemo(
    () => [
      { label: "Live", apps: APPS.filter((a) => a.status === "live") },
      { label: "WIP", apps: APPS.filter((a) => a.status === "wip") },
      { label: "Idea", apps: APPS.filter((a) => a.status === "idea") },
    ],
    [],
  );

  if (!open) return null;

  const onPick = (a: AppEntry) => {
    if (a.accessInfoUrl) {
      window.location.assign(a.accessInfoUrl);
    } else if (a.vercelUrl) {
      if (a.openInNewTab === false) {
        window.location.assign(a.vercelUrl);
      } else {
        window.open(a.vercelUrl, "_blank", "noopener,noreferrer");
      }
    } else {
      document
        .getElementById("apps-carousel")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    onClose();
  };

  return (
    <div
      ref={ref}
      className="absolute right-0 top-[calc(100%+6px)] w-[280px] max-h-[70vh] overflow-y-auto no-scrollbar rounded-md border border-rule-soft/70 bg-ink-2/95 backdrop-blur-xl shadow-2xl z-50"
    >
      {groups.map((g) =>
        g.apps.length === 0 ? null : (
          <div key={g.label} className="py-1">
            <div className="px-3 py-1 font-mono text-[9px] uppercase tracking-[0.22em] text-paper-faint/70">
              {g.label}
            </div>
            {g.apps.map((a) => {
              const launchable = Boolean(a.vercelUrl || a.accessInfoUrl);
              return (
                <button
                  key={a.slug}
                  type="button"
                  onClick={() => onPick(a)}
                  className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left hover:bg-paper/[0.04] transition-colors"
                >
                  <span
                    className={cn(
                      "w-4 h-4 shrink-0 grid place-items-center [&>svg]:w-4 [&>svg]:h-4",
                      launchable ? "text-brass" : "text-paper-faint",
                    )}
                  >
                    {getAppIcon(a.slug)}
                  </span>
                  <span
                    className={cn(
                      "text-[12px] truncate",
                      launchable ? "text-paper" : "text-paper-dim",
                    )}
                  >
                    {a.name}
                  </span>
                  {launchable && (
                    <span className="ml-auto font-mono text-[10px] text-paper-faint">
                      ↗
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ),
      )}
    </div>
  );
}

function BarBtn({
  icon,
  label,
  onClick,
  active,
  jarvisId,
}: {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
  active?: boolean;
  jarvisId?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-expanded={active}
      data-jarvis-id={jarvisId}
      data-jarvis-label={label}
      data-jarvis-source="src/components/top-bar.tsx"
      className={cn(
        "hidden sm:flex items-center gap-1.5 h-8 px-2.5 rounded-md border transition-colors",
        active
          ? "border-brass/50 bg-brass-dim text-brass"
          : "border-rule-soft/60 bg-ink-2/40 hover:bg-ink-2/70 hover:border-rule text-paper-dim hover:text-paper",
      )}
    >
      {icon}
      <span className="font-mono text-[10px] uppercase tracking-[0.2em]">
        {label}
      </span>
    </button>
  );
}

function BarIconBtn({
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className="w-8 h-8 grid place-items-center rounded-md text-paper-dim hover:text-paper hover:bg-ink-2/60 transition-colors"
    >
      {children}
    </button>
  );
}
