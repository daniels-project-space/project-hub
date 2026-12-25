/** A local write-ahead record for paid-capable manual checks. This contains no
 * credentials or results. Keep uncertain entries until their outcome is known. */
export type HuntRequest = { huntId: string; requestId: string; expectedRevision: number };
const PREFIX = "project-hub:hunt-request:v1:";

function validate(value: unknown): HuntRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid saved hunt request.");
  const item = value as Record<string, unknown>;
  if (typeof item.huntId !== "string" || item.huntId.length < 1 || item.huntId.length > 256 ||
      typeof item.requestId !== "string" || !/^[A-Za-z0-9_-]{16,80}$/.test(item.requestId) ||
      typeof item.expectedRevision !== "number" || !Number.isSafeInteger(item.expectedRevision) || item.expectedRevision < 0 ||
      Object.keys(item).sort().join(",") !== "expectedRevision,huntId,requestId") {
    throw new Error("Invalid saved hunt request.");
  }
  return { huntId: item.huntId, requestId: item.requestId, expectedRevision: item.expectedRevision };
}
function decode(raw: string, key: string): HuntRequest {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("Invalid saved hunt request."); }
  const request = validate(parsed);
  if (key !== PREFIX + request.requestId) throw new Error("Invalid saved hunt request.");
  return request;
}
function matches(a: HuntRequest, b: HuntRequest): boolean {
  return a.huntId === b.huntId && a.requestId === b.requestId && a.expectedRevision === b.expectedRevision;
}

/** Throws if storage is unavailable or any journal entry is corrupted. */
export function listHuntRequests(storage: Storage): HuntRequest[] {
  const result: HuntRequest[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const raw = storage.getItem(key);
    if (raw === null) throw new Error("Saved hunt requests changed while loading; try again.");
    result.push(decode(raw, key));
  }
  return result;
}

/** Must complete successfully before dispatching a request. */
export function recordHuntRequest(storage: Storage, value: HuntRequest): void {
  const request = validate(value), key = PREFIX + request.requestId;
  const existing = storage.getItem(key);
  if (existing !== null && !matches(decode(existing, key), request)) throw new Error("Hunt request identity already exists.");
  if (existing === null) storage.setItem(key, JSON.stringify(request));
  const stored = storage.getItem(key);
  if (stored === null || !matches(decode(stored, key), request)) throw new Error("Hunt request could not be saved.");
}

/** Call only after an authoritative terminal response, never merely on timeout. */
export function removeHuntRequest(storage: Storage, value: HuntRequest): void {
  const request = validate(value), key = PREFIX + request.requestId, raw = storage.getItem(key);
  if (raw === null) return;
  if (!matches(decode(raw, key), request)) throw new Error("Hunt request identity does not match.");
  storage.removeItem(key);
  if (storage.getItem(key) !== null) throw new Error("Hunt request could not be cleared.");
}
