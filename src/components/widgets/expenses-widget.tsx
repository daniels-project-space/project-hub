"use client";

import { useState, useMemo, useRef, useCallback } from "react";
import { Receipt, Plus, Trash2, Maximize2, Repeat } from "lucide-react";
import { useHubQuery, useHubMutation } from "@/lib/hub-react";
import { HubConflictError } from "@/lib/hub-realtime-client";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { WidgetSlot } from "../widget-slot";
import { EmptyState } from "@/components/ui/empty-state";
import { EditableValue } from "@/components/ui/editable-value";
import { Sheet } from "@/components/ui/sheet";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Types — mirror convex/schema.ts `expenses` table
// ---------------------------------------------------------------------------
interface Expense {
  _id: Id<"expenses">;
  revision?: number;
  name: string;
  amountGBP: number;
  category?: string;
  recurring?: boolean;
  dueDay?: number;
  createdAt: number;
  ownerId?: string;
}

// ---------------------------------------------------------------------------
// GBP formatter
// ---------------------------------------------------------------------------
const gbp = (n: number) =>
  new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);

// ---------------------------------------------------------------------------
// Quick-add row — name + amount + add (mirrors v1 hub-exp-input-row)
// ---------------------------------------------------------------------------
function QuickAdd({ onAdd, disabled }: { onAdd: (name: string, amount: number) => Promise<boolean>; disabled: boolean }) {
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);

  const submit = async () => {
    const n = name.trim();
    const a = parseFloat(amount);
    if (disabled || inFlight.current || !n || !Number.isFinite(a) || a <= 0) return;
    inFlight.current = true;
    setPending(true);
    try { if (await onAdd(n, a)) { setName(""); setAmount(""); } }
    finally { inFlight.current = false; setPending(false); }
  };

  return (
    <div className="rounded-lg border border-rule-soft/40 bg-ink-2/40 px-2 py-1.5 flex items-center gap-2">
      <input
        type="text"
        disabled={disabled || pending}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
        placeholder="Subscription name"
        className="flex-1 min-w-0 bg-transparent outline-none text-sm text-paper placeholder:text-paper-faint"
      />
      <div className="flex items-center gap-0.5 shrink-0">
        <span className="font-mono text-[11px] text-paper-faint">£</span>
        <input
          type="number"
          disabled={disabled || pending}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
          placeholder="0.00"
          step="0.01"
          inputMode="decimal"
          className="w-16 bg-transparent outline-none text-sm text-paper placeholder:text-paper-faint text-right"
        />
      </div>
      <button
        type="button"
        onClick={() => void submit()}
        disabled={disabled || pending}
        aria-label="Add expense"
        className="shrink-0 rounded bg-rose-soft/15 border border-rose-soft/30 px-2 py-0.5 text-rose-soft hover:bg-rose-soft/25 transition-colors"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

type ExpenseUpdate = { id: Id<"expenses">; expectedRevision: number; name?: string; amountGBP?: number };

function ExpenseEditable({ value, revision, onSave, placeholder, type, className, inputClassName }: {
  value: string; revision: number; onSave: (value: string, revision: number) => Promise<boolean>; placeholder: string;
  type?: "text" | "number"; className?: string; inputClassName?: string;
}) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const editRevision = useRef<number | undefined>(undefined);
  if (saving) return <span aria-busy="true">{draft}</span>;
  return <EditableValue value={draft ?? value} type={type} placeholder={placeholder} className={className} inputClassName={inputClassName} preserveDraftWhileEditing onEditStart={() => { editRevision.current ??= revision; }} onEditEnd={(changed) => { if (!changed && draft === undefined) editRevision.current = undefined; }} onCommit={(next) => {
    if (inFlight.current) return;
    inFlight.current = true; setDraft(next); setSaving(true);
    void onSave(next, editRevision.current ?? revision).then(saved => { if (saved) { setDraft(undefined); editRevision.current = undefined; } })
      .finally(() => { inFlight.current = false; setSaving(false); });
  }} />;
}

// ---------------------------------------------------------------------------
// Main widget
// ---------------------------------------------------------------------------
export function ExpensesWidget() {
  const { data: expenseData, error: expensesError } = useHubQuery(api.expenses.list);
  const expenses = expenseData as Expense[] | undefined;
  const addExpense = useHubMutation(api.expenses.add);
  const updateExpense = useHubMutation(api.expenses.update);
  const removeExpense = useHubMutation(api.expenses.remove);
  const [operationError, setOperationError] = useState<string>();
  const active = useRef(new Set<string>());
  const perform = useCallback(async (key: string, operation: () => Promise<unknown>) => {
    if (active.current.has(key)) { setOperationError("An expense change is already in progress."); return false; }
    active.current.add(key); setOperationError(undefined);
    try { await operation(); return true; }
    catch (error) { setOperationError(error instanceof HubConflictError ? "This expense changed elsewhere. Review the current value before trying again; copy any draft before reloading." : "The expense change could not be confirmed. Check your expenses before trying again."); return false; }
    finally { active.current.delete(key); }
  }, []);
  const saveExpense = useCallback((args: ExpenseUpdate) => perform(String(args.id), () => updateExpense(args)), [perform, updateExpense]);
  const deleteExpense = useCallback((id: Id<"expenses">, expectedRevision: number) => perform(String(id), () => removeExpense({ id, expectedRevision })), [perform, removeExpense]);
  const saveName = useCallback((id: Id<"expenses">, value: string, expectedRevision: number) => {
    if (!value.trim()) { setOperationError("Enter an expense name."); return Promise.resolve(false); }
    return saveExpense({ id, expectedRevision, name: value.trim() });
  }, [saveExpense]);
  const saveAmount = useCallback((id: Id<"expenses">, value: string, expectedRevision: number) => {
    const amountGBP = parseFloat(value);
    if (!Number.isFinite(amountGBP) || amountGBP <= 0) { setOperationError("Enter an amount above zero."); return Promise.resolve(false); }
    return saveExpense({ id, expectedRevision, amountGBP });
  }, [saveExpense]);

  // Total monthly outflow (v1 summed all expense rows as the monthly figure).
  const total = useMemo(
    () => (expenses ?? []).reduce((s, e) => s + (Number.isFinite(e.amountGBP) ? e.amountGBP : 0), 0),
    [expenses],
  );

  // "accrued so far this month" — pro-rata of the monthly outflow (v1 hub-exp-modal-accrued).
  const accrued = useMemo(() => {
    const now = new Date();
    const dayOfMonth = now.getDate();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    return total * (dayOfMonth / daysInMonth);
  }, [total]);

  const [expandOpen, setExpandOpen] = useState(false);

  return (
    <WidgetSlot
      size="medium"
      label="Expenses · Subscriptions"
      action={
        <button
          type="button"
          aria-label="Expand expenses"
          onClick={() => setExpandOpen(true)}
          className="p-1 rounded text-paper-faint hover:text-paper"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
      }
    >
      <div className="flex flex-col gap-2 p-2">
        {operationError && <p role="alert" className="text-sm text-rose-soft">{operationError}</p>}
        {/* Headline — monthly outflow (negative, rose) */}
        {expenses !== undefined && <div className="rounded-lg border border-rose-soft/25 bg-rose-soft/[0.06] px-3 py-2.5">
          <div className="font-mono text-[24px] leading-none font-semibold text-rose-soft tabular-nums">
            <span className="opacity-70">−</span>
            {gbp(total).replace("£", "£")}
          </div>
          <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.16em] text-paper-faint">
            monthly outflow
            <span className="text-paper-dim/80">
              {" · "}
              {gbp(accrued)} accrued so far
            </span>
          </div>
        </div>}

        {/* Quick-add */}
        <QuickAdd disabled={expenses === undefined} onAdd={(name, amountGBP) => perform("add", () => addExpense({ name, amountGBP }))} />

        {/* List */}
        {expensesError ? (
          <p role="alert" className="text-sm text-paper-faint">{expensesError} <a className="underline" href="/vault">Open vault</a></p>
        ) : expenses === undefined ? (
          <div className="py-6 flex items-center justify-center">
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-paper-faint animate-pulse">
              loading…
            </span>
          </div>
        ) : expenses.length === 0 ? (
          <EmptyState
            icon={<Receipt className="w-6 h-6" />}
            title="No expenses yet"
            hint="Add a subscription above"
          />
        ) : (
          <ul className="flex flex-col gap-1">
            {expenses.map((exp) => (
              <li
                key={exp._id}
                className="group flex items-center gap-2 rounded-lg border border-rule-soft/40 bg-ink-2/60 px-2 py-1.5"
              >
                <div className="flex-1 min-w-0 text-sm text-paper truncate">
                  <ExpenseEditable
                    value={exp.name}
                    revision={exp.revision ?? 0}
                    onSave={(name, revision) => saveName(exp._id, name, revision)}
                    placeholder="Name…"
                    className="w-full text-sm"
                  />
                </div>
                <div className="shrink-0 font-mono text-[13px] text-rose-soft tabular-nums">
                  <ExpenseEditable
                    value={String(exp.amountGBP)}
                    revision={exp.revision ?? 0}
                    type="number"
                    onSave={(value, revision) => saveAmount(exp._id, value, revision)}
                    placeholder="0"
                    className={cn("text-right", "before:content-['£'] before:opacity-60")}
                    inputClassName="w-20 text-right"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void deleteExpense(exp._id, exp.revision ?? 0)}
                  aria-label="Delete expense"
                  className="shrink-0 opacity-0 group-hover:opacity-100 text-paper-faint hover:text-rose-soft transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ExpandedExpensesSheet
        open={expandOpen}
        onClose={() => setExpandOpen(false)}
        expenses={expenses}
        total={total}
        accrued={accrued}
        saveName={saveName}
        saveAmount={saveAmount}
        removeExpense={deleteExpense}
        error={operationError ?? expensesError}
      />
    </WidgetSlot>
  );
}

// ── Expanded detail view (Sheet) ────────────────────────────────────────────
// Fuller ledger: grouped by category with per-category subtotals, recurring /
// due-day badges, and the same inline-edit + delete affordances as the
// compact list. Mirrors wealth-widget's HistorySheet convention.
function ExpandedExpensesSheet({
  open,
  onClose,
  expenses,
  total,
  accrued,
  saveName,
  saveAmount,
  removeExpense,
  error,
}: {
  open: boolean;
  onClose: () => void;
  expenses: Expense[] | undefined;
  total: number;
  accrued: number;
  saveName: (id: Id<"expenses">, value: string, revision: number) => Promise<boolean>;
  saveAmount: (id: Id<"expenses">, value: string, revision: number) => Promise<boolean>;
  removeExpense: (id: Id<"expenses">, revision: number) => Promise<boolean>;
  error?: string;
}) {
  const groups = useMemo(() => {
    const byCat = new Map<string, Expense[]>();
    for (const e of expenses ?? []) {
      const key = e.category?.trim() || "Uncategorized";
      const list = byCat.get(key) ?? [];
      list.push(e);
      byCat.set(key, list);
    }
    return [...byCat.entries()]
      .map(([category, items]) => ({
        category,
        items,
        subtotal: items.reduce((s, e) => s + (Number.isFinite(e.amountGBP) ? e.amountGBP : 0), 0),
      }))
      .sort((a, b) => b.subtotal - a.subtotal);
  }, [expenses]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={expenses === undefined ? "Expenses" : `Expenses · ${expenses.length} total`}
      side="center"
      className="max-w-2xl w-[min(94vw,640px)]"
    >
      <div className="space-y-5">
        {error && <p role="alert" className="text-sm text-rose-soft">{error}</p>}
        {expenses === undefined && !error && <p className="text-sm text-paper-faint">Loading expenses…</p>}
        {expenses !== undefined && <>
        {/* header: total + accrued (same figures as the compact card) */}
        <div className="flex items-end justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-paper-faint">
              Monthly outflow
            </p>
            <p className="mt-1 font-display italic font-light text-[36px] leading-none tabular-nums text-rose-soft">
              −{gbp(total)}
            </p>
            <p className="mt-1 font-mono text-[10px] text-paper-faint">
              {gbp(accrued)} accrued so far this month
            </p>
          </div>
          <Badge tone="rose">{groups.length} categor{groups.length === 1 ? "y" : "ies"}</Badge>
        </div>

        {/* category breakdown */}
        {groups.length === 0 ? (
          <EmptyState icon={<Receipt className="w-6 h-6" />} title="No expenses yet" />
        ) : (
          <div className="space-y-3">
            {groups.map(({ category, items, subtotal }) => (
              <Card key={category} className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-paper-dim">
                    {category}
                  </p>
                  <p className="font-mono text-[12px] tabular-nums text-rose-soft">
                    −{gbp(subtotal)}
                  </p>
                </div>
                <ul className="flex flex-col gap-1">
                  {items.map((exp) => (
                    <li
                      key={exp._id}
                      className="group flex items-center gap-2 rounded-lg border border-rule-soft/40 bg-ink-2/60 px-2 py-1.5"
                    >
                      <div className="flex-1 min-w-0 text-sm text-paper truncate">
                        <ExpenseEditable
                          value={exp.name}
                          revision={exp.revision ?? 0}
                          onSave={(name, revision) => saveName(exp._id, name, revision)}
                          placeholder="Name…"
                          className="w-full text-sm"
                        />
                      </div>
                      {exp.recurring && (
                        <span title="Recurring" className="shrink-0 text-paper-faint">
                          <Repeat className="w-3 h-3" />
                        </span>
                      )}
                      {exp.dueDay && (
                        <Badge tone="default">day {exp.dueDay}</Badge>
                      )}
                      <div className="shrink-0 font-mono text-[13px] text-rose-soft tabular-nums">
                        <ExpenseEditable
                          value={String(exp.amountGBP)}
                          revision={exp.revision ?? 0}
                          type="number"
                          onSave={(value, revision) => saveAmount(exp._id, value, revision)}
                          placeholder="0"
                          className={cn("text-right", "before:content-['£'] before:opacity-60")}
                          inputClassName="w-20 text-right"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => void removeExpense(exp._id, exp.revision ?? 0)}
                        aria-label="Delete expense"
                        className="shrink-0 opacity-0 group-hover:opacity-100 text-paper-faint hover:text-rose-soft transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        )}
        </>}
      </div>
    </Sheet>
  );
}
