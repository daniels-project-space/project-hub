import { describe, expect, it } from "vitest";
import { listHuntRequests, recordHuntRequest, removeHuntRequest } from "./hunt-request-journal";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: key => data.get(key) ?? null,
    key: index => [...data.keys()][index] ?? null,
    removeItem: key => { data.delete(key); },
    setItem: (key, value) => { data.set(key, value); },
  };
}
const first = { huntId: "hunt-a", requestId: "fixture-request-00000001", expectedRevision: 0 };
const second = { huntId: "hunt-a", requestId: "fixture-request-00000002", expectedRevision: 1 };

describe("hunt request journal", () => {
  it("retains independent request identities across reloads and removes only the resolved identity", () => {
    const storage = memoryStorage();
    recordHuntRequest(storage, first);
    recordHuntRequest(storage, second);
    expect(listHuntRequests(storage)).toEqual([first, second]);
    removeHuntRequest(storage, first);
    expect(listHuntRequests(storage)).toEqual([second]);
  });

  it("fails closed if storage cannot persist or verify a request before dispatch", () => {
    const storage = memoryStorage();
    storage.setItem = () => { throw new Error("quota"); };
    expect(() => recordHuntRequest(storage, first)).toThrow();
    const deceptive = memoryStorage();
    deceptive.setItem = () => {};
    expect(() => recordHuntRequest(deceptive, first)).toThrow();
  });

  it("does not overwrite a different or corrupted identity", () => {
    const storage = memoryStorage();
    recordHuntRequest(storage, first);
    expect(() => recordHuntRequest(storage, { ...first, expectedRevision: 1 })).toThrow();
    expect(listHuntRequests(storage)).toEqual([first]);
    const key = storage.key(0)!;
    storage.setItem(key, "broken");
    expect(() => listHuntRequests(storage)).toThrow();
    expect(() => recordHuntRequest(storage, first)).toThrow();
    expect(() => removeHuntRequest(storage, first)).toThrow();
    expect(storage.getItem(key)).toBe("broken");
  });

  it("rejects malformed or unsafe records and preserves unrelated storage", () => {
    const storage = memoryStorage();
    storage.setItem("other-app", "keep");
    expect(() => recordHuntRequest(storage, { ...first, expectedRevision: -1 })).toThrow();
    expect(() => recordHuntRequest(storage, { ...first, requestId: "short" })).toThrow();
    expect(storage.getItem("other-app")).toBe("keep");
    expect(listHuntRequests(storage)).toEqual([]);
  });
});
