package dev.midplane.taar.core

import org.json.JSONArray
import org.json.JSONObject

/**
 * The household to-do list (PROTOCOL.md "To-do list"). A port of relay/public/js/list.js; both must
 * pass fixtures/todo-merge.json. Pure logic: no I/O, not thread-safe (callers lock).
 */
object Todo {
    const val MAX_TEXT = 500
    const val MAX_OP_ITEMS = 100
    const val TOMBSTONE_TTL_MS = 60L * 24 * 3600_000
    const val LIST_QUEUE_MS = 30L * 24 * 3600_000
    const val SNAPSHOT_CHUNK_CHARS = 40_000
    private const val MAX_SAFE = 9_007_199_254_740_991L // JavaScript's Number.MAX_SAFE_INTEGER
    private val ID_RE = Regex("^[A-Za-z0-9_-]{22}$")

    /** [value, clock, deviceId]. Higher clock wins; equal clocks are settled by device id. */
    data class Stamp<T>(val value: T, val clock: Long, val device: String) {
        fun newerThan(o: Stamp<*>) = clock > o.clock || (clock == o.clock && device > o.device)
        fun toJson(): JSONArray = JSONArray().put(value).put(clock).put(device)
    }

    data class Record(
        val id: String,
        val created: Long,
        val text: Stamp<String>? = null,
        val done: Stamp<Boolean>? = null,
        val deleted: Stamp<Boolean>? = null,
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("id", id)
            put("created", created)
            text?.let { put("text", it.toJson()) }
            done?.let { put("done", it.toJson()) }
            deleted?.let { put("deleted", it.toJson()) }
        }
    }

    private fun <T> pick(a: Stamp<T>?, b: Stamp<T>?): Stamp<T>? = when {
        a == null -> b
        b == null -> a
        b.newerThan(a) -> b
        else -> a
    }

    /** Merges [inc] into [local]. Delete always wins. */
    fun merge(local: Record?, inc: Record): Record {
        val l = local ?: inc
        val created = minOf(l.created, inc.created)
        val deleted = pick(l.deleted, inc.deleted)
        if (deleted != null) return Record(inc.id, created, deleted = deleted)
        return Record(inc.id, created, text = pick(l.text, inc.text), done = pick(l.done, inc.done))
    }

    /** A JSON number that JavaScript would read as a safe integer, else null. */
    private fun safeLong(v: Any?): Long? = when (v) {
        is Int -> v.toLong()
        is Long -> v
        is Double -> if (v % 1.0 == 0.0 && kotlin.math.abs(v) <= MAX_SAFE) v.toLong() else null
        is Number -> safeLong(v.toDouble())
        else -> null
    }?.takeIf { kotlin.math.abs(it) <= MAX_SAFE }

    private fun <T> stamp(j: JSONObject, key: String, sender: String?, value: (Any?) -> T?): Result<Stamp<T>?> {
        if (!j.has(key)) return Result.success(null)
        val a = j.opt(key) as? JSONArray ?: return Result.failure(IllegalArgumentException(key))
        if (a.length() != 3) return Result.failure(IllegalArgumentException(key))
        val v = value(a.opt(0)) ?: return Result.failure(IllegalArgumentException(key))
        val clock = safeLong(a.opt(1))?.takeIf { it >= 0 } ?: return Result.failure(IllegalArgumentException(key))
        val dev = (a.opt(2) as? String)?.takeIf { ID_RE.matches(it) } ?: return Result.failure(IllegalArgumentException(key))
        if (sender != null && dev != sender) return Result.failure(IllegalArgumentException(key))
        return Result.success(Stamp(v, clock, dev))
    }

    /** Parses and checks a record from the wire. With [sender], every stamp must be that device's own. */
    fun parse(j: JSONObject?, sender: String? = null): Record? {
        if (j == null) return null
        val id = (j.opt("id") as? String)?.takeIf { ID_RE.matches(it) } ?: return null
        val created = safeLong(j.opt("created"))?.takeIf { it > 0 } ?: return null
        val text = stamp(j, "text", sender) { v -> (v as? String)?.takeIf { it.isNotEmpty() && it.length <= MAX_TEXT } }.getOrElse { return null }
        val done = stamp(j, "done", sender) { v -> v as? Boolean }.getOrElse { return null }
        val deleted = stamp(j, "deleted", sender) { v -> (v as? Boolean)?.takeIf { it } }.getOrElse { return null }
        if (text == null && done == null && deleted == null) return null
        return Record(id, created, text, done, deleted)
    }

    fun opPayloads(records: List<Record>): List<JSONObject> =
        records.chunked(MAX_OP_ITEMS).map { chunk ->
            JSONObject().put("v", 1).put("kind", "todo-op").put("items", JSONArray(chunk.map { it.toJson() }))
        }

    fun snapshotPayload(records: List<Record>): JSONObject =
        JSONObject().put("v", 1).put("kind", "todo-snapshot").put("items", JSONArray(records.map { it.toJson() }))

    fun syncPayload(): JSONObject = JSONObject().put("v", 1).put("kind", "todo-sync")

    fun isListPayload(p: JSONObject) = p.optInt("v") == 1 && p.optString("kind") in setOf("todo-op", "todo-snapshot", "todo-sync")

    /** One row as shown. [by] and [at] are the device and time of the latest change. */
    data class Row(val id: String, val created: Long, val text: String, val done: Boolean, val by: String, val at: Long)
}

/** The list as this device holds it. Edits apply locally and return the records to send in a `todo-op`. */
class TodoList(val deviceId: String, private val now: () -> Long = System::currentTimeMillis) {
    val records = LinkedHashMap<String, Todo.Record>()
    var maxClock = 0L
        private set

    /** Hybrid logical clock: wall time, but always past every clock seen. */
    fun tick(): Long {
        maxClock = maxOf(now(), maxClock + 1)
        return maxClock
    }

    /** Merges records from the wire; invalid ones are skipped. True if anything changed. */
    fun apply(items: JSONArray?, sender: String? = null): Boolean {
        var changed = false
        for (i in 0 until (items?.length() ?: 0)) {
            val r = Todo.parse(items!!.optJSONObject(i), sender) ?: continue
            if (merge(r)) changed = true
        }
        return changed
    }

    private fun merge(r: Todo.Record): Boolean {
        listOfNotNull(r.text, r.done, r.deleted).forEach { maxClock = maxOf(maxClock, it.clock) }
        val before = records[r.id]
        val after = Todo.merge(before, r)
        if (after == before) return false
        records[r.id] = after
        return true
    }

    private fun edit(rs: List<Todo.Record>): List<Todo.Record> {
        rs.forEach { merge(it) }
        return rs
    }

    fun add(text: String, id: String = Crypto.randomId()): List<Todo.Record> {
        val c = tick()
        return edit(listOf(Todo.Record(id, c, text = Todo.Stamp(clean(text), c, deviceId), done = Todo.Stamp(false, c, deviceId))))
    }

    fun setText(id: String, text: String): List<Todo.Record> {
        val r = live(id) ?: return emptyList()
        return edit(listOf(Todo.Record(id, r.created, text = Todo.Stamp(clean(text), tick(), deviceId))))
    }

    fun setDone(id: String, done: Boolean): List<Todo.Record> {
        val r = live(id) ?: return emptyList()
        return edit(listOf(Todo.Record(id, r.created, done = Todo.Stamp(done, tick(), deviceId))))
    }

    fun remove(ids: Collection<String>): List<Todo.Record> {
        val c = tick()
        return edit(ids.mapNotNull { id ->
            records[id]?.takeIf { it.deleted == null }?.let { Todo.Record(id, it.created, deleted = Todo.Stamp(true, c, deviceId)) }
        })
    }

    fun clearDone(): List<Todo.Record> = remove(visible().filter { it.done }.map { it.id })

    fun live(id: String): Todo.Record? = records[id]?.takeIf { it.deleted == null && it.text != null }

    fun visible(): List<Todo.Row> = records.values
        .filter { it.deleted == null && it.text != null }
        .map { r ->
            val last = listOfNotNull<Todo.Stamp<*>>(r.text, r.done).reduce { a, b -> if (b.newerThan(a)) b else a }
            Todo.Row(r.id, r.created, r.text!!.value, r.done?.value ?: false, last.device, last.clock)
        }
        .sortedWith(compareBy<Todo.Row> { it.done }.thenByDescending { it.created }.thenBy { it.id })

    fun purge() {
        val cutoff = now() - Todo.TOMBSTONE_TTL_MS
        records.values.removeAll { it.deleted != null && it.deleted.clock < cutoff }
    }

    /** The whole list as `todo-snapshot` payloads, each small enough for one envelope. */
    fun snapshots(): List<JSONObject> {
        purge()
        val out = mutableListOf<JSONObject>()
        var cur = mutableListOf<Todo.Record>()
        var size = 0
        for (r in records.values) {
            val n = r.toJson().toString().length + 1
            if (cur.isNotEmpty() && size + n > Todo.SNAPSHOT_CHUNK_CHARS) {
                out += Todo.snapshotPayload(cur)
                cur = mutableListOf()
                size = 0
            }
            cur += r
            size += n
        }
        out += Todo.snapshotPayload(cur)
        return out
    }

    fun toJson(): JSONObject = JSONObject().put("records", JSONArray(records.values.map { it.toJson() })).put("maxClock", maxClock)

    companion object {
        fun fromJson(deviceId: String, j: JSONObject?, now: () -> Long = System::currentTimeMillis): TodoList {
            val l = TodoList(deviceId, now)
            val a = j?.optJSONArray("records")
            for (i in 0 until (a?.length() ?: 0)) Todo.parse(a!!.optJSONObject(i))?.let { l.records[it.id] = it }
            l.maxClock = maxOf(j?.optLong("maxClock") ?: 0L, l.records.values.flatMap { listOfNotNull(it.text, it.done, it.deleted) }.maxOfOrNull { it.clock } ?: 0L)
            return l
        }

        // Android (ICU) treats \s as Unicode whitespace; it rejects the (?U) flag.
        private val SPACE = Regex("\\s+")

        fun clean(text: String): String {
            val t = text.replace(SPACE, " ").trim().take(Todo.MAX_TEXT)
            require(t.isNotEmpty()) { "Type something first." }
            return t
        }
    }
}
