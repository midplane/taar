// The household to-do list on the laptop page: local state in IndexedDB, edits sent to every other
// device as encrypted `list` items, incoming ops merged as they arrive. See PROTOCOL.md "To-do list".
import * as C from "./js/crypto.js";
import { LIST_QUEUE_MS, MAX_TEXT, TodoList, isListPayload, opPayloads, syncPayload } from "./js/list.js";

const $ = (id) => document.getElementById(id);
const UNDO_MS = 5000;

/**
 * @param {{ api: Function, store: any, ctx: () => ({ cfg: any, keys: any, roster: Map<string, any> } | null), loadRoster: () => Promise<void> }} deps
 */
export function createTodo({ api, store, ctx, loadRoster }) {
  let list = null;
  let outbox = []; // payloads not yet delivered to every device: { payload, to: [deviceIds] }
  let lastSync = 0;
  let flushing = null;
  let pulling = null;
  const pendingDeletes = new Map(); // id → timer
  let editing = null; // id of the item whose text is being edited

  async function save() {
    await store.set("todo", { list: list.toJSON(), outbox, lastSync });
  }

  async function load(deviceId) {
    const saved = await store.get("todo");
    list = TodoList.fromJSON(deviceId, saved?.list);
    outbox = saved?.outbox ?? [];
    lastSync = saved?.lastSync ?? 0;
    list.purge();
    render();
  }

  function reset() {
    list = null;
    outbox = [];
    lastSync = 0;
    for (const t of pendingDeletes.values()) clearTimeout(t);
    pendingDeletes.clear();
    $("todo-items").replaceChildren();
  }

  // ---------- sending ----------

  /** Queues payloads for every other device (or one), then tries to deliver. */
  async function queue(payloads, only) {
    const c = ctx();
    if (!c || !payloads.length) return;
    const to = [...c.roster.values()].filter((d) => d.id !== c.cfg.id && (!only || d.id === only)).map((d) => d.id);
    if (!to.length) return;
    for (const payload of payloads) outbox.push({ payload, to });
    await save();
    flush();
  }

  function flush() {
    if (flushing) return flushing;
    // Cleared in .finally(), which always runs after this assignment (a body that finishes without
    // awaiting would otherwise clear it first and leave a settled promise here for good).
    flushing = (async () => {
      try {
        while (outbox.length) {
          const c = ctx();
          if (!c) return;
          const job = outbox[0];
          for (const id of [...job.to]) {
            const d = c.roster.get(id);
            if (d) {
              const { env } = await C.seal({
                recipientEncPub: await C.importEncPub(d.encPub),
                signerSigPriv: c.keys.sig.privateKey,
                info: C.INFO.item,
                aad: C.itemAad(c.cfg.hid, c.cfg.id, d.id),
                payload: job.payload,
              });
              const r = await api("POST", `/api/h/${c.cfg.hid}/items`, { to: d.id, env, class: "list" });
              if (r.status >= 500 || r.status === 429 || r.status === 0) throw new Error(`send ${r.status}`);
              // 4xx other than 429: the device is gone or the item is invalid; drop it rather than retry forever.
            }
            job.to.splice(job.to.indexOf(id), 1);
          }
          outbox.shift();
          await save();
        }
      } catch (e) {
        console.debug("[taar] list send will retry:", e.message);
        setTimeout(flush, 10_000);
      }
    })().finally(() => {
      flushing = null;
      renderStatus();
    });
    return flushing;
  }

  // ---------- receiving ----------

  /** Opens and applies one relay item of class `list`. Returns false if it couldn't be read. */
  async function receive(raw) {
    const c = ctx();
    if (!c) return false;
    let from = c.roster.get(raw.from);
    if (!from) {
      await loadRoster().catch(() => {});
      from = ctx()?.roster.get(raw.from);
    }
    if (!from) return false;
    const aad = C.itemAad(c.cfg.hid, raw.from, c.cfg.id);
    if (!(await C.verifyEnvelope(raw.env, aad, await C.importSigPub(from.sigPub)))) return false;
    let payload;
    try {
      ({ payload } = await C.openEnvelope(raw.env, aad, c.keys.enc.privateKey, C.INFO.item));
    } catch {
      return false;
    }
    if (!isListPayload(payload)) return false;
    if (payload.kind === "todo-sync") {
      await queue(list.snapshots(), from.id);
      return true;
    }
    if (list.apply(payload.items, payload.kind === "todo-op" ? from.id : undefined)) {
      await save();
      render();
    }
    return true;
  }

  /** A list item pushed over the WebSocket. */
  async function onLive(raw) {
    if (!list) return;
    await receive(raw);
    const c = ctx();
    if (c) await api("POST", `/api/h/${c.cfg.hid}/ack`, { upTo: raw.id }).catch(() => {});
  }

  /** Fetches everything queued, then asks for a snapshot if this browser is new or was away too long. */
  function pull() {
    if (pulling) return pulling;
    pulling = (async () => {
      try {
        const c = ctx();
        if (!c || !list) return;
        let after = 0;
        for (;;) {
          const r = await api("GET", `/api/h/${c.cfg.hid}/items?class=list&after=${after}`);
          if (r.status !== 200) return;
          for (const it of r.data.items) {
            await receive(it);
            after = it.id;
          }
          if (!r.data.more) break;
        }
        if (after) await api("POST", `/api/h/${c.cfg.hid}/ack`, { upTo: after });
        const stale = !lastSync || Date.now() - lastSync > LIST_QUEUE_MS - 24 * 3600_000;
        lastSync = Date.now();
        await save();
        if (stale) await queue([syncPayload()]);
        flush();
      } catch (e) {
        console.debug("[taar] list pull failed:", e.message);
      }
    })().finally(() => {
      pulling = null;
    });
    return pulling;
  }

  // ---------- editing ----------

  async function edit(records) {
    if (!records.length) return;
    render();
    await save();
    await queue(opPayloads(records));
  }

  $("todo-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("todo-input");
    const text = input.value.trim();
    if (!text || !list) return;
    input.value = "";
    await edit(list.add(text, C.randomId()));
  });

  $("todo-clear").addEventListener("click", async () => {
    if (list) await edit(list.clearDone());
  });

  function scheduleDelete(id) {
    pendingDeletes.set(
      id,
      setTimeout(async () => {
        pendingDeletes.delete(id);
        hideUndo(id);
        await edit(list.remove([id]));
      }, UNDO_MS),
    );
    render();
    showUndo(id);
  }

  function undoDelete(id) {
    clearTimeout(pendingDeletes.get(id));
    pendingDeletes.delete(id);
    hideUndo(id);
    render();
  }

  function showUndo(id) {
    const bar = $("todo-undo");
    bar.dataset.id = id;
    bar.hidden = false;
  }

  function hideUndo(id) {
    const bar = $("todo-undo");
    if (bar.dataset.id === id) bar.hidden = true;
  }

  $("todo-undo-btn").addEventListener("click", () => undoDelete($("todo-undo").dataset.id));

  // ---------- rendering ----------

  function who(deviceId) {
    const c = ctx();
    if (deviceId === c?.cfg.id) return "this browser";
    return c?.roster.get(deviceId)?.name ?? "a removed device";
  }

  function fmtWhen(ms) {
    const d = Date.now() - ms;
    if (d < 60_000) return "just now";
    if (d < 3600_000) return `${Math.round(d / 60_000)} min ago`;
    if (d < 86_400_000) return `${Math.round(d / 3600_000)} h ago`;
    return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  }

  function render() {
    if (!list) return;
    const ul = $("todo-items");
    const rows = list.visible().filter((r) => !pendingDeletes.has(r.id));
    const keep = editing && rows.some((r) => r.id === editing) ? ul.querySelector(`li[data-id="${CSS.escape(editing)}"]`) : null;
    ul.replaceChildren(...rows.map((r) => (r.id === editing && keep ? keep : row(r))));
    $("todo-empty").hidden = rows.length > 0;
    const done = rows.filter((r) => r.done).length;
    $("todo-clear").hidden = done === 0;
    $("todo-clear").textContent = `Clear ${done} done`;
    $("tab-todo-count").textContent = String(rows.length - done || "");
    renderStatus();
  }

  function renderStatus() {
    const n = outbox.length;
    $("todo-status").textContent = n ? `${n} change${n === 1 ? "" : "s"} waiting to send` : "";
  }

  function row(r) {
    const li = $("tpl-todo").content.firstElementChild.cloneNode(true);
    li.dataset.id = r.id;
    li.classList.toggle("done", r.done);
    const box = li.querySelector("input[type=checkbox]");
    box.checked = r.done;
    box.setAttribute("aria-label", `Done: ${r.text}`);
    box.addEventListener("change", () => edit(list.setDone(r.id, box.checked)));
    const text = li.querySelector(".todo-text");
    text.textContent = r.text;
    text.addEventListener("click", () => startEdit(li, r));
    li.querySelector(".todo-meta").textContent = `${who(r.by)} · ${fmtWhen(r.at)}`;
    li.querySelector(".todo-delete").setAttribute("aria-label", `Delete: ${r.text}`);
    li.querySelector(".todo-delete").addEventListener("click", () => scheduleDelete(r.id));
    return li;
  }

  function startEdit(li, r) {
    editing = r.id;
    const text = li.querySelector(".todo-text");
    const input = document.createElement("input");
    input.className = "todo-edit";
    input.maxLength = MAX_TEXT;
    input.value = r.text;
    text.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async (commit) => {
      if (done) return;
      done = true;
      editing = null;
      const v = input.value.trim();
      if (commit && v && v !== r.text) await edit(list.setText(r.id, v));
      else render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
  }

  // Refresh "10 min ago" labels now and then.
  setInterval(() => {
    if (list && !editing) render();
  }, 60_000);

  return { load, reset, pull, onLive, flush };
}
