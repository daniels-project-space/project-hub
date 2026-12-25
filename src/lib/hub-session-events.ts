export const HUB_SESSION_EVENT = "hub-session-changed";
export const HUB_SESSION_STORAGE_KEY = "project-hub-session-change";

/** A non-secret notification so other open Hub tabs clear or refresh data. */
export function notifyHubSessionChange(authenticated: boolean) {
  window.dispatchEvent(new CustomEvent(HUB_SESSION_EVENT, { detail: { authenticated } }));
  try { localStorage.setItem(HUB_SESSION_STORAGE_KEY, JSON.stringify({ authenticated, nonce: crypto.randomUUID() })); }
  catch { /* The same-tab event still works when storage is disabled. */ }
}
