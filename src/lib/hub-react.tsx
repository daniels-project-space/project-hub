"use client";

import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import { convexToJson, jsonToConvex, type Value } from "convex/values";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { HubRealtimeClient, type HubSnapshot } from "./hub-realtime-client";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "./hub-session-events";

const Context = createContext<HubRealtimeClient | null>(null);

export function HubTransportProvider({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<HubRealtimeClient | null>(null);
  useEffect(() => {
    const active = new HubRealtimeClient();
    const initial = window.setTimeout(() => setClient(active), 0);
    const reconnect = () => active.reconnect();
    const change = (event: Event) => {
      const authenticated = (event as CustomEvent<{ authenticated?: boolean }>).detail?.authenticated;
      if (authenticated === false) active.signOut(); else if (authenticated === true) active.reconnect();
    };
    const storage = (event: StorageEvent) => {
      if (event.key !== HUB_SESSION_STORAGE_KEY || !event.newValue) return;
      try { change(new CustomEvent(HUB_SESSION_EVENT, { detail: JSON.parse(event.newValue) })); } catch { /* Ignore malformed notifications. */ }
    };
    window.addEventListener("focus", reconnect);
    window.addEventListener(HUB_SESSION_EVENT, change);
    window.addEventListener("storage", storage);
    return () => { window.clearTimeout(initial); window.removeEventListener("focus", reconnect); window.removeEventListener(HUB_SESSION_EVENT, change); window.removeEventListener("storage", storage); active.dispose(); };
  }, []);
  return <Context.Provider value={client}>{children}</Context.Provider>;
}

export function useHubQuery<Query extends FunctionReference<"query">>(reference: Query, args: Omit<FunctionArgs<Query>, "vaultSession" | "vaultToken"> | "skip" = {} as Omit<FunctionArgs<Query>, "vaultSession" | "vaultToken">): { data: FunctionReturnType<Query> | undefined; error?: string } {
  const client = useContext(Context), name = getFunctionName(reference);
  const encoded = args === "skip" ? "skip" : JSON.stringify(convexToJson(args as Record<string, Value | undefined>));
  const key = name + ":" + encoded;
  const [state, setState] = useState<{ key: string; snapshot: HubSnapshot }>();
  useEffect(() => {
    if (!client || encoded === "skip") return;
    const decoded = jsonToConvex(JSON.parse(encoded)) as Record<string, Value>;
    return client.watch(name, decoded, snapshot => setState({ key, snapshot }));
  }, [client, encoded, key, name]);
  const snapshot = state?.key === key ? state.snapshot : undefined;
  return { data: snapshot?.ready ? snapshot.value as FunctionReturnType<Query> : undefined, error: snapshot?.error };
}

export function useHubMutation<Mutation extends FunctionReference<"mutation">>(reference: Mutation) {
  const client = useContext(Context), name = getFunctionName(reference);
  return useCallback((args: Omit<FunctionArgs<Mutation>, "vaultSession" | "vaultToken">): Promise<FunctionReturnType<Mutation>> => {
    if (!client) return Promise.reject(new Error("Hub connection is not ready."));
    return client.call("mutation", name, args as Record<string, Value | undefined>) as Promise<FunctionReturnType<Mutation>>;
  }, [client, name]);
}

export function useHubAction<Action extends FunctionReference<"action">>(reference: Action) {
  const client = useContext(Context), name = getFunctionName(reference);
  return useCallback((args: Omit<FunctionArgs<Action>, "vaultSession" | "vaultToken">): Promise<FunctionReturnType<Action>> => {
    if (!client) return Promise.reject(new Error("Hub connection is not ready."));
    return client.call("action", name, args as Record<string, Value | undefined>) as Promise<FunctionReturnType<Action>>;
  }, [client, name]);
}
