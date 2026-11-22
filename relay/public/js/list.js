// The household to-do list: records, last-write-wins merge, and the payloads that carry them.
// Pure logic, no I/O. Used by the laptop page and the Node test devices; the Android app has a
// Kotlin port that must pass the same cases (fixtures/todo-merge.json). See PROTOCOL.md "To-do list".

export const MAX_TEXT = 500;
export const MAX_OP_ITEMS = 100;
export const TOMBSTONE_TTL_MS = 60 * 24 * 3600_000; // deleted items are forgotten after 60 days
export const LIST_QUEUE_MS = 30 * 24 * 3600_000; // how long the relay keeps list ops
export const SNAPSHOT_CHUNK_CHARS = 40_000; // keeps each envelope well under the relay's 64 KB

const ID_RE = /^[A-Za-z0-9_-]{22}$/;

/** A stamp is [value, clock, deviceId]. Greater clock wins; equal clocks are settled by device id. */
export function newer(a, b) {
  return a[1] > b[1] || (a[1] === b[1] && a[2] > b[2]);
}

const pick = (a, b) => (!a ? b : !b ? a : newer(b, a) ? b : a);

/** Merges one incoming record into the local one (either may be undefined). Delete always wins. */
export function mergeRecord(local, inc) {
  if (!local) local = inc;
  const created = Math.min(local.created, inc.created);
  const deleted = pick(local.deleted, inc.deleted);
  if (deleted) return { id: inc.id, created, deleted };
  const out = { id: inc.id, created };
  const text = pick(local.text, inc.text);
  const done = pick(local.done, inc.done);
  if (text) out.text = text;
  if (done) out.done = done;
  return out;
}

function validStamp(s, check, sender) {
  return (
    Array.isArray(s) &&
    s.length === 3 &&
    check(s[0]) &&
    Number.isSafeInteger(s[1]) &&
    s[1] >= 0 &&
    typeof s[2] === "string" &&
    ID_RE.test(s[2]) &&
    (sender === undefined || s[2] === sender)
  );
}

/** Checks a record from the wire. With `sender`, every stamp must be that device's own (ops, not snapshots). */
export function validRecord(r, sender) {
  if (!r || typeof r !== "object" || typeof r.id !== "string" || !ID_RE.test(r.id)) return false;
  if (!Number.isSafeInteger(r.created) || r.created <= 0) return false;
  if (r.text !== undefined && !validStamp(r.text, (v) => typeof v === "string" && v.length > 0 && v.length <= MAX_TEXT, sender)) return false;
  if (r.done !== undefined && !validStamp(r.done, (v) => typeof v === "boolean", sender)) return false;
  if (r.deleted !== undefined && !validStamp(r.deleted, (v) => v === true, sender)) return false;
  return r.text !== undefined || r.done !== undefined || r.deleted !== undefined;
}

/**
 * The list as one device holds it. `deviceId` stamps local edits; `now` is injectable for tests.
 * Every edit method applies the change locally and returns the records to send as a `todo-op`.
 */
export class TodoList {
  constructor(deviceId, { records = [], maxClock = 0, now = () => Date.now() } = {}) {
    this.deviceId = deviceId;
    this.now = now;
    this.maxClock = maxClock;
    /** @type {Map<string, any>} */
    this.records = new Map(records.map((r) => [r.id, r]));
  }

  toJSON() {
    return { records: [...this.records.values()], maxClock: this.maxClock };
  }

  static fromJSON(deviceId, j, opts = {}) {
    return new TodoList(deviceId, { ...opts, records: j?.records ?? [], maxClock: j?.maxClock ?? 0 });
  }

  /** Hybrid logical clock: wall time, but always past every clock seen so far. */
  tick() {
    this.maxClock = Math.max(this.now(), this.maxClock + 1);
    return this.maxClock;
  }

  /** Merges records from another device. Invalid ones are skipped. Returns true if anything changed. */
  apply(records, sender) {
    let changed = false;
    for (const r of records ?? []) {
      if (!validRecord(r, sender)) continue;
      for (const s of [r.text, r.done, r.deleted]) if (s) this.maxClock = Math.max(this.maxClock, s[1]);
      const before = this.records.get(r.id);
      const after = mergeRecord(before, r);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        this.records.set(r.id, after);
        changed = true;
      }
    }
    return changed;
  }

  #edit(records) {
    this.apply(records);
    return records;
  }

  add(text, id) {
    const c = this.tick();
    return this.#edit([{ id, created: c, text: [clean(text), c, this.deviceId], done: [false, c, this.deviceId] }]);
  }

  setText(id, text) {
    const r = this.live(id);
    return r ? this.#edit([{ id, created: r.created, text: [clean(text), this.tick(), this.deviceId] }]) : [];
  }

  setDone(id, done) {
    const r = this.live(id);
    return r ? this.#edit([{ id, created: r.created, done: [Boolean(done), this.tick(), this.deviceId] }]) : [];
  }

  remove(ids) {
    const c = this.tick();
    const out = [];
    for (const id of ids) {
      const r = this.records.get(id);
      if (r && !r.deleted) out.push({ id, created: r.created, deleted: [true, c, this.deviceId] });
    }
    return this.#edit(out);
  }

  clearDone() {
    return this.remove(this.visible().filter((r) => r.done).map((r) => r.id));
  }

  live(id) {
    const r = this.records.get(id);
    return r && !r.deleted && r.text ? r : null;
  }

  /** Items to show: open ones first, then done; newest first within each. */
  visible() {
    return [...this.records.values()]
      .filter((r) => !r.deleted && r.text)
      .map((r) => ({ id: r.id, created: r.created, text: r.text[0], done: r.done?.[0] ?? false, by: lastBy(r), at: lastAt(r) }))
      .sort((a, b) => Number(a.done) - Number(b.done) || b.created - a.created || (a.id < b.id ? -1 : 1));
  }

  /** Forgets tombstones older than 60 days. */
  purge() {
    const cutoff = this.now() - TOMBSTONE_TTL_MS;
    for (const [id, r] of this.records) if (r.deleted && r.deleted[1] < cutoff) this.records.delete(id);
  }

  /** The whole list as `todo-snapshot` payloads, each small enough for one envelope. */
  snapshots() {
    this.purge();
    const out = [];
    let cur = [];
    let size = 0;
    for (const r of this.records.values()) {
      const n = JSON.stringify(r).length + 1;
      if (cur.length && size + n > SNAPSHOT_CHUNK_CHARS) {
        out.push(snapshotPayload(cur));
        cur = [];
        size = 0;
      }
      cur.push(r);
      size += n;
    }
    out.push(snapshotPayload(cur)); // an empty list still answers a sync request
    return out;
  }
}

function clean(text) {
  const t = String(text).replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  if (!t) throw new Error("empty item");
  return t;
}

const lastStamp = (r) => [r.text, r.done].filter(Boolean).reduce((a, b) => (newer(b, a) ? b : a));
const lastBy = (r) => lastStamp(r)[2];
const lastAt = (r) => lastStamp(r)[1];

/** Splits records into `todo-op` payloads of at most MAX_OP_ITEMS records. */
export function opPayloads(records) {
  const out = [];
  for (let i = 0; i < records.length; i += MAX_OP_ITEMS) out.push({ v: 1, kind: "todo-op", items: records.slice(i, i + MAX_OP_ITEMS) });
  return out;
}

export const snapshotPayload = (items) => ({ v: 1, kind: "todo-snapshot", items });
export const syncPayload = () => ({ v: 1, kind: "todo-sync" });
export const isListPayload = (p) => p?.v === 1 && (p.kind === "todo-op" || p.kind === "todo-snapshot" || p.kind === "todo-sync");
