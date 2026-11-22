import { DurableObject } from "cloudflare:workers";
import { fail, ID_RE, ok, type Result, sha256Hex } from "./util";

/** A roster entry as stored: signed by the phone that added the device. The relay can't verify trust; clients do. */
export interface SignedEntry {
  body: string; // base64url(JSON EntryBody)
  sig: string;
}

interface EntryBody {
  v: 1;
  id: string;
  name: string;
  kind: "phone" | "laptop";
  encPub: string;
  sigPub: string;
  addedBy: string;
  addedAt: number;
}

/** `code`: one-time codes, kept minutes. `list`: to-do list ops and snapshots, kept weeks. */
export type ItemClass = "code" | "list";
export const isItemClass = (c: unknown): c is ItemClass => c === "code" || c === "list";

export interface Item {
  id: number;
  from: string;
  storedAt: number;
  class: ItemClass;
  env: unknown;
}

interface Caller {
  id: string;
  kind: "phone" | "laptop";
}

interface SocketState {
  deviceId?: string;
}

const MAX_DEVICES = 20;
const LIMITS: Record<ItemClass, { items: number; envChars: number }> = {
  code: { items: 1000, envChars: 8192 },
  list: { items: 5000, envChars: 65_536 },
};
const LIST_PAGE = 500;
const PUB_RE = /^[A-Za-z0-9_-]{87}$/; // 65-byte uncompressed P-256 point
const HASH_RE = /^[0-9a-f]{64}$/;

function decodeBody(entry: SignedEntry): EntryBody | null {
  try {
    if (typeof entry?.body !== "string" || typeof entry?.sig !== "string" || entry.sig.length > 200) return null;
    const s = atob(entry.body.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((entry.body.length + 3) % 4));
    const b = JSON.parse(new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)))) as EntryBody;
    const valid =
      b.v === 1 &&
      ID_RE.test(b.id) &&
      ID_RE.test(b.addedBy) &&
      typeof b.name === "string" &&
      b.name.length > 0 &&
      b.name.length <= 60 &&
      (b.kind === "phone" || b.kind === "laptop") &&
      PUB_RE.test(b.encPub) &&
      PUB_RE.test(b.sigPub) &&
      Number.isFinite(b.addedAt);
    return valid ? b : null;
  } catch {
    return null;
  }
}

/**
 * One per household. Holds the device roster, a short-lived inbox per device,
 * and the WebSockets of devices that are watching their inbox live.
 */
export class Household extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS devices (
          id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL,
          entry TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          to_id TEXT NOT NULL,
          from_id TEXT NOT NULL,
          stored_at INTEGER NOT NULL,
          env TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS items_to ON items (to_id, stored_at);
      `);
      const cols = this.sql.exec<{ name: string }>("PRAGMA table_info(items)").toArray();
      if (!cols.some((c) => c.name === "class")) {
        this.sql.exec("ALTER TABLE items ADD COLUMN class TEXT NOT NULL DEFAULT 'code'");
      }
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  private get ttl(): number {
    return Number(this.env.ITEM_TTL_MS) || 15 * 60_000;
  }

  private get listTtl(): number {
    return Number(this.env.LIST_TTL_MS) || 30 * 24 * 3600_000;
  }

  private ttlOf(cls: ItemClass): number {
    return cls === "list" ? this.listTtl : this.ttl;
  }

  private caller(tokenHash: string): Caller | null {
    const row = this.sql
      .exec<{ id: string; kind: string }>("SELECT id, kind FROM devices WHERE token_hash = ?", tokenHash)
      .toArray()[0];
    return row ? { id: row.id, kind: row.kind as Caller["kind"] } : null;
  }

  // ---------- roster ----------

  /** Creates the household with its founding phone. Only works on an empty household. */
  async init(entry: SignedEntry, tokenHash: string): Promise<Result<{ id: string }>> {
    const b = decodeBody(entry);
    if (!b || !HASH_RE.test(tokenHash)) return fail(400, "invalid entry");
    if (b.kind !== "phone" || b.addedBy !== b.id) return fail(400, "founder must be a self-signed phone");
    const count = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM devices").one().n;
    if (count > 0) return fail(409, "household already exists");
    this.sql.exec(
      "INSERT INTO devices (id, token_hash, kind, entry, created_at) VALUES (?, ?, ?, ?, ?)",
      b.id,
      tokenHash,
      b.kind,
      JSON.stringify(entry),
      Date.now(),
    );
    return ok({ id: b.id });
  }

  async whoami(tokenHash: string): Promise<Result<Caller>> {
    const c = this.caller(tokenHash);
    return c ? ok(c) : fail(401, "unauthorized");
  }

  async roster(tokenHash: string): Promise<Result<{ entries: SignedEntry[] }>> {
    if (!this.caller(tokenHash)) return fail(401, "unauthorized");
    const rows = this.sql.exec<{ entry: string }>("SELECT entry FROM devices ORDER BY created_at").toArray();
    return ok({ entries: rows.map((r) => JSON.parse(r.entry) as SignedEntry) });
  }

  /** A phone registers a device it just paired with. */
  async addDevice(tokenHash: string, entry: SignedEntry, newTokenHash: string): Promise<Result<{ id: string }>> {
    const c = this.caller(tokenHash);
    if (!c) return fail(401, "unauthorized");
    if (c.kind !== "phone") return fail(403, "only phones can pair devices");
    const b = decodeBody(entry);
    if (!b || !HASH_RE.test(newTokenHash)) return fail(400, "invalid entry");
    if (b.addedBy !== c.id) return fail(400, "entry must be added by the caller");
    const count = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM devices").one().n;
    if (count >= MAX_DEVICES) return fail(429, "too many devices");
    const clash = this.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM devices WHERE id = ? OR token_hash = ?", b.id, newTokenHash)
      .one().n;
    if (clash > 0) return fail(409, "device already exists");
    this.sql.exec(
      "INSERT INTO devices (id, token_hash, kind, entry, created_at) VALUES (?, ?, ?, ?, ?)",
      b.id,
      newTokenHash,
      b.kind,
      JSON.stringify(entry),
      Date.now(),
    );
    this.broadcast({ type: "roster" });
    return ok({ id: b.id });
  }

  /** A phone removes any device; any device can remove itself (unpair). */
  async removeDevice(tokenHash: string, id: string): Promise<Result<undefined>> {
    const c = this.caller(tokenHash);
    if (!c) return fail(401, "unauthorized");
    if (c.kind !== "phone" && c.id !== id) return fail(403, "forbidden");
    const n = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM devices WHERE id = ?", id).one().n;
    if (n === 0) return fail(404, "no such device");
    this.sql.exec("DELETE FROM devices WHERE id = ?", id);
    this.sql.exec("DELETE FROM items WHERE to_id = ?", id);
    for (const ws of this.ctx.getWebSockets()) {
      const st = ws.deserializeAttachment() as SocketState | null;
      if (st?.deviceId === id) ws.close(4001, "device removed");
    }
    this.broadcast({ type: "roster" });
    return ok(undefined);
  }

  // ---------- items ----------

  async putItem(tokenHash: string, to: string, env: unknown, cls: ItemClass = "code"): Promise<Result<{ id: number; storedAt: number }>> {
    const c = this.caller(tokenHash);
    if (!c) return fail(401, "unauthorized");
    if (!ID_RE.test(to)) return fail(400, "invalid recipient");
    if (to === c.id) return fail(400, "cannot send to yourself");
    const exists = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM devices WHERE id = ?", to).one().n;
    if (exists === 0) return fail(404, "no such device");
    const envText = JSON.stringify(env);
    if (!env || typeof env !== "object" || envText.length > LIMITS[cls].envChars) return fail(400, "invalid envelope");
    const total = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM items WHERE class = ?", cls).one().n;
    if (total >= LIMITS[cls].items) return fail(429, "too many items");

    const storedAt = Date.now();
    const id = this.sql
      .exec<{ id: number }>(
        "INSERT INTO items (to_id, from_id, stored_at, class, env) VALUES (?, ?, ?, ?, ?) RETURNING id",
        to,
        c.id,
        storedAt,
        cls,
        envText,
      )
      .one().id;

    const due = storedAt + this.ttlOf(cls);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > due) await this.ctx.storage.setAlarm(due);

    const item: Item = { id, from: c.id, storedAt, class: cls, env };
    for (const ws of this.ctx.getWebSockets()) {
      const st = ws.deserializeAttachment() as SocketState | null;
      if (st?.deviceId === to) this.safeSend(ws, { type: "item", item });
    }
    return ok({ id, storedAt });
  }

  async items(tokenHash: string, since: number): Promise<Result<{ items: Item[]; ttlMs: number; now: number }>> {
    const c = this.caller(tokenHash);
    if (!c) return fail(401, "unauthorized");
    return ok({ items: this.inbox(c.id, since), ttlMs: this.ttl, now: Date.now() });
  }

  /** List ops for the caller with an id above `after`, oldest first, a page at a time. */
  async listItems(tokenHash: string, after: number): Promise<Result<{ items: Item[]; more: boolean; ttlMs: number; now: number }>> {
    const c = this.caller(tokenHash);
    if (!c) return fail(401, "unauthorized");
    const rows = this.sql
      .exec<{ id: number; from_id: string; stored_at: number; env: string }>(
        "SELECT id, from_id, stored_at, env FROM items WHERE to_id = ? AND class = 'list' AND id > ? AND stored_at >= ? ORDER BY id LIMIT ?",
        c.id,
        Number.isSafeInteger(after) ? after : 0,
        Date.now() - this.listTtl,
        LIST_PAGE + 1,
      )
      .toArray();
    const items = rows.slice(0, LIST_PAGE).map((r): Item => ({ id: r.id, from: r.from_id, storedAt: r.stored_at, class: "list", env: JSON.parse(r.env) }));
    return ok({ items, more: rows.length > LIST_PAGE, ttlMs: this.listTtl, now: Date.now() });
  }

  /** The caller has applied its list ops up to `upTo`; the relay can drop them early. */
  async ackList(tokenHash: string, upTo: number): Promise<Result<undefined>> {
    const c = this.caller(tokenHash);
    if (!c) return fail(401, "unauthorized");
    if (!Number.isSafeInteger(upTo) || upTo < 0) return fail(400, "invalid upTo");
    this.sql.exec("DELETE FROM items WHERE to_id = ? AND class = 'list' AND id <= ?", c.id, upTo);
    return ok(undefined);
  }

  private inbox(deviceId: string, since: number): Item[] {
    const floor = Math.max(Number.isFinite(since) ? since : 0, Date.now() - this.ttl);
    return this.sql
      .exec<{ id: number; from_id: string; stored_at: number; env: string }>(
        "SELECT id, from_id, stored_at, env FROM items WHERE to_id = ? AND class = 'code' AND stored_at >= ? ORDER BY id LIMIT 200",
        deviceId,
        floor,
      )
      .toArray()
      .map((r) => ({ id: r.id, from: r.from_id, storedAt: r.stored_at, class: "code", env: JSON.parse(r.env) }));
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    let next = Infinity;
    for (const cls of ["code", "list"] as const) {
      this.sql.exec("DELETE FROM items WHERE class = ? AND stored_at <= ?", cls, now - this.ttlOf(cls));
      const t = this.sql.exec<{ t: number | null }>("SELECT MIN(stored_at) AS t FROM items WHERE class = ?", cls).one().t;
      if (t !== null) next = Math.min(next, t + this.ttlOf(cls));
    }
    if (next !== Infinity) await this.ctx.storage.setAlarm(next);
  }

  // ---------- live inbox (WebSocket hibernation) ----------

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({} satisfies SocketState);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const st = (ws.deserializeAttachment() as SocketState | null) ?? {};
    let msg: { type?: string; token?: string; since?: number };
    try {
      msg = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch {
      ws.close(1003, "invalid message");
      return;
    }
    if (st.deviceId) return; // authenticated sockets only receive; pings are auto-answered

    if (msg.type !== "auth" || typeof msg.token !== "string" || msg.token.length > 128) {
      ws.close(4001, "unauthorized");
      return;
    }
    const c = this.caller(await sha256Hex(msg.token));
    if (!c) {
      ws.close(4001, "unauthorized");
      return;
    }
    ws.serializeAttachment({ deviceId: c.id } satisfies SocketState);
    this.safeSend(ws, {
      type: "ready",
      deviceId: c.id,
      ttlMs: this.ttl,
      now: Date.now(),
      items: this.inbox(c.id, Number(msg.since) || 0),
    });
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 ? 1000 : code, "closing");
    } catch {
      // already closed
    }
  }

  private broadcast(msg: unknown): void {
    for (const ws of this.ctx.getWebSockets()) {
      const st = ws.deserializeAttachment() as SocketState | null;
      if (st?.deviceId) this.safeSend(ws, msg);
    }
  }

  private safeSend(ws: WebSocket, msg: unknown): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket went away; it will be cleaned up by the runtime
    }
  }
}
