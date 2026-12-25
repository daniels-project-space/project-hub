"use client";

/** Trip checklist: protected live snapshot and one revision-fenced operation at a time.
 * An unconfirmed write retains its operation identity for explicit replay. */

import { useEffect, useRef, useState } from "react";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { HubConflictError } from "@/lib/hub-realtime-client";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "@/lib/hub-session-events";
import { emptyTodoJournal, readTodoJournal, writeTodoJournal, type TodoJournal, type TodoOperation as Operation } from "@/lib/trip-todo-journal";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  GripVertical,
  Trash2,
  Plus,
  Check,
  Square,
  ListChecks,
} from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id, Doc } from "../../../convex/_generated/dataModel";

type Todo = Doc<"tripTodos">;

function SortableTodo({
  todo,
  onToggle,
  onRemove,
  disabled,
}: {
  todo: Todo;
  onToggle: (id: Id<"tripTodos">) => void;
  onRemove: (id: Id<"tripTodos">) => void;
  disabled: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: todo._id, disabled });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };
  return (
    <li
      ref={setNodeRef}
      style={style}
      className="group flex items-center gap-2 rounded-lg border border-rule-soft/40 bg-ink-2/30 px-2 py-1.5"
    >
      <button
        type="button"
        disabled={disabled}
        aria-label="drag to reorder"
        className="shrink-0 cursor-grab touch-none text-paper-faint/60 hover:text-paper-faint active:cursor-grabbing"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onToggle(todo._id)}
        aria-label={todo.done ? "mark not done" : "mark done"}
        className={`shrink-0 transition-colors ${
          todo.done ? "text-emerald-soft" : "text-paper-faint hover:text-brass"
        }`}
      >
        {todo.done ? (
          <Check className="h-4 w-4" />
        ) : (
          <Square className="h-4 w-4" />
        )}
      </button>
      <span
        className={`flex-1 min-w-0 truncate text-[12px] leading-tight ${
          todo.done ? "line-through text-paper-faint" : "text-paper"
        }`}
      >
        {todo.text}
      </span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onRemove(todo._id)}
        aria-label="delete todo"
        className="shrink-0 text-paper-faint opacity-0 transition-opacity hover:text-rose-soft group-hover:opacity-100"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </li>
  );
}

export function TripTodos({ tripId }: { tripId: Id<"trips"> }) {
  const { data: snapshot, error } = useHubQuery(api.tripExtras.getTodosState, { tripId });
  const addTodo = useHubMutation(api.tripExtras.addTodo);
  const toggleTodo = useHubMutation(api.tripExtras.toggleTodo);
  const removeTodo = useHubMutation(api.tripExtras.removeTodo);
  const reorderTodos = useHubMutation(api.tripExtras.reorderTodos);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<Operation | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<"uncertain" | "conflict" | null>(null);
  const [minimumRevision, setMinimumRevision] = useState(0);
  const [locked, setLocked] = useState(false);
  const [journalReady, setJournalReady] = useState(false);
  const [storageIssue, setStorageIssue] = useState<"read" | "write" | null>(null);
  const journalRef = useRef<TodoJournal>(emptyTodoJournal());
  const inFlight = useRef(false);
  const pendingRef = useRef<Operation | null>(null);
  const mounted = useRef(false);
  const lockedRef = useRef(false);
  const generation = useRef(0);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  useEffect(() => {
    mounted.current = true;
    try {
      const saved = readTodoJournal(window.sessionStorage, tripId);
      journalRef.current = saved; pendingRef.current = saved.pending;
      // Restore the external write-ahead record before enabling any controls.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setText(saved.draft); setPending(saved.pending); setMinimumRevision(saved.minimumRevision);
      setMessage(saved.pending ? "uncertain" : null); setStorageIssue(null);
    } catch { setStorageIssue("read"); }
    setJournalReady(true);
    function changeSession(authenticated: boolean | undefined) {
      if (authenticated === false) {
        generation.current++; lockedRef.current = true; setLocked(true);
        if (pendingRef.current) setMessage("uncertain");
      } else if (authenticated === true) { lockedRef.current = false; setLocked(false); }
    }
    const local = (event: Event) => changeSession((event as CustomEvent<{ authenticated?: boolean }>).detail?.authenticated);
    const storage = (event: StorageEvent) => {
      if (event.key !== HUB_SESSION_STORAGE_KEY || !event.newValue) return;
      try { changeSession(JSON.parse(event.newValue).authenticated); } catch { /* Ignore malformed notifications. */ }
    };
    window.addEventListener(HUB_SESSION_EVENT, local);
    window.addEventListener("storage", storage);
    return () => {
      mounted.current = false;
      // Fence the current generation so a late response cannot mutate this editor.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      window.removeEventListener(HUB_SESSION_EVENT, local);
      window.removeEventListener("storage", storage);
    };
  }, [tripId]);

  const list = snapshot?.todos ?? [];
  const remaining = list.filter((t) => !t.done).length;
  const waitingForSnapshot = !!snapshot && snapshot.revision < minimumRevision;
  const disabled = locked || !!error || !journalReady || !!storageIssue || !snapshot || waitingForSnapshot || busy || !!pending;

  function saveJournal(next: TodoJournal): boolean {
    journalRef.current = next;
    try { writeTodoJournal(window.sessionStorage, tripId, next); setStorageIssue(null); return true; }
    catch { setStorageIssue("write"); return false; }
  }
  function changeText(value: string) {
    setText(value);
    if (storageIssue !== "read") saveJournal({ ...journalRef.current, draft: value });
  }
  function retryStorage() {
    if (storageIssue === "read") {
      try {
        const saved = readTodoJournal(window.sessionStorage, tripId);
        journalRef.current = saved; pendingRef.current = saved.pending;
        setText(saved.draft); setPending(saved.pending); setMinimumRevision(saved.minimumRevision);
        setMessage(saved.pending ? "uncertain" : null); setStorageIssue(null);
      } catch { setStorageIssue("read"); }
    } else saveJournal(journalRef.current);
  }

  async function send(operation: Operation) {
    if (inFlight.current || lockedRef.current || !mounted.current) return;
    pendingRef.current = operation; setPending(operation);
    if (!saveJournal({ ...journalRef.current, pending: operation })) { setMessage("uncertain"); return; }
    const currentGeneration = generation.current;
    inFlight.current = true; setBusy(true); setMessage(null);
    try {
      const base = { tripId: operation.tripId, operationId: operation.operationId, expectedRevision: operation.expectedRevision };
      if (operation.kind === "add") await addTodo({ ...base, text: operation.text });
      else if (operation.kind === "toggle") await toggleTodo({ ...base, todoId: operation.todoId });
      else if (operation.kind === "remove") await removeTodo({ ...base, todoId: operation.todoId });
      else await reorderTodos({ ...base, orderedIds: operation.orderedIds });
      if (!mounted.current || generation.current !== currentGeneration) return;
      const draft = operation.kind === "add" && journalRef.current.draft.trim() === operation.text ? "" : journalRef.current.draft;
      const next = { ...journalRef.current, draft, pending: null, minimumRevision: operation.expectedRevision + 1 };
      if (!saveJournal(next)) { journalRef.current = { ...next, pending: operation }; setMessage("uncertain"); return; }
      setMinimumRevision(next.minimumRevision); setText(draft);
      pendingRef.current = null; setPending(null);
    } catch (failure) {
      if (!mounted.current || generation.current !== currentGeneration) return;
      if (failure instanceof HubConflictError) {
        const next = { ...journalRef.current, pending: null, minimumRevision: operation.expectedRevision + 1 };
        if (!saveJournal(next)) { journalRef.current = { ...next, pending: operation }; setMessage("uncertain"); return; }
        setMinimumRevision(next.minimumRevision);
        pendingRef.current = null; setPending(null); setMessage("conflict");
      } else setMessage("uncertain");
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function start(value: Omit<Extract<Operation, { kind: "add" }>, "tripId" | "operationId" | "expectedRevision"> | { kind: "toggle" | "remove"; todoId: Id<"tripTodos"> } | { kind: "reorder"; orderedIds: Id<"tripTodos">[] }) {
    if (disabled || inFlight.current || pendingRef.current || !snapshot) return;
    void send({ ...value, tripId, operationId: crypto.randomUUID(), expectedRevision: snapshot.revision } as Operation);
  }
  const add = () => { const trimmed = text.trim(); if (trimmed) start({ kind: "add", text: trimmed }); };
  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (disabled || !over || active.id === over.id) return;
    const ids = list.map((t) => t._id);
    const oldIdx = ids.indexOf(active.id as Id<"tripTodos">), newIdx = ids.indexOf(over.id as Id<"tripTodos">);
    if (oldIdx >= 0 && newIdx >= 0) start({ kind: "reorder", orderedIds: arrayMove(ids, oldIdx, newIdx) });
  };

  if (locked || error === "Vault sign-in required.") return <p role="status" className="text-[12px] text-paper-faint">Vault sign-in required.</p>;
  if (error) return <p role="alert" className="text-[12px] text-amber">Checklist could not be loaded. Your draft is retained while this page stays open.</p>;
  if (snapshot === null) return <p role="status" className="text-[12px] text-paper-faint">This trip is unavailable.</p>;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-paper-faint">
          <ListChecks className="h-3.5 w-3.5 text-brass/80" /> To-do
        </p>
        {list.length > 0 && (
          <span className="font-mono text-[10px] tabular-nums text-paper-faint">
            {remaining} left
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 rounded-lg border border-rule-soft/50 bg-ink-2/40 px-2.5 py-1.5">
        <Plus className="h-3.5 w-3.5 shrink-0 text-brass/80" />
        <input
          type="text"
          disabled={!journalReady || storageIssue === "read"}
          value={text}
          onChange={(e) => changeText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="add a to-do…"
          className="flex-1 min-w-0 bg-transparent outline-none text-[12px] text-paper placeholder:text-paper-faint"
        />
        <button
          type="button"
          onClick={add}
          disabled={disabled || !text.trim()}
          className="shrink-0 rounded border border-brass/40 bg-brass/10 px-2 py-0.5 text-[10px] font-mono uppercase tracking-[0.12em] text-brass hover:bg-brass/20 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          Add
        </button>
      </div>

      <p className="text-[10px] text-paper-faint">Drafts and unconfirmed changes are stored in this browser tab, including after sign-out.</p>
      {storageIssue && <p role="alert" className="text-[11px] text-amber">Checklist recovery storage is unavailable or invalid. Changes are paused. <button type="button" className="underline" onClick={retryStorage}>Retry storage</button></p>}
      {message === "uncertain" && pending && <p role="alert" className="text-[11px] text-amber">The last checklist change could not be confirmed. <button type="button" className="underline disabled:opacity-50" disabled={busy || !!storageIssue} onClick={() => void send(pending)}>Retry the same change</button></p>}
      {message === "conflict" && <p role="alert" className="text-[11px] text-amber">The checklist changed elsewhere. Review the current list before trying again.</p>}
      {waitingForSnapshot && <p role="status" className="text-[11px] text-paper-faint">Updating checklist…</p>}

      {snapshot === undefined ? (
        <p className="text-[11px] text-paper-faint py-2">Loading…</p>
      ) : list.length === 0 ? (
        <p className="text-[11px] text-paper-faint py-2">
          Nothing to do yet — add a task above.
        </p>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={list.map((t) => t._id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="space-y-1">
              {list.map((t) => (
                <SortableTodo
                  key={t._id}
                  todo={t}
                  disabled={disabled}
                  onToggle={(id) => start({ kind: "toggle", todoId: id })}
                  onRemove={(id) => start({ kind: "remove", todoId: id })}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}
    </div>
  );
}

export default TripTodos;
