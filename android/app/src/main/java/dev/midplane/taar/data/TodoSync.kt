package dev.midplane.taar.data

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dev.midplane.taar.core.Crypto
import dev.midplane.taar.core.Household
import dev.midplane.taar.core.RelayException
import dev.midplane.taar.core.Todo
import dev.midplane.taar.core.TodoList
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

private const val TAG = "Taar"

/**
 * The to-do list on this phone (PROTOCOL.md "To-do list"): local state in the vault, edits queued in an
 * outbox and sent to every other device as `list` items, incoming items merged. Network calls block;
 * call them off the main thread.
 */
object TodoSync {
    private val lock = Any()
    private val sendLock = Any()
    private var list: TodoList? = null
    /** Payloads not yet delivered: { payload, to: [deviceIds] or null for "every other device" }. */
    private val outbox = mutableListOf<JSONObject>()
    private var lastSync = 0L

    private val _rows = MutableStateFlow<List<Todo.Row>>(emptyList())
    val rows: StateFlow<List<Todo.Row>> = _rows
    private val _waiting = MutableStateFlow(0)
    /** Changes saved here but not yet delivered. */
    val waiting: StateFlow<Int> = _waiting

    private fun ensure(ctx: Context): TodoList? {
        Store.load(ctx)
        val me = Store.member.value ?: return null
        list?.takeIf { it.deviceId == me.id }?.let { return it }
        val saved = Store.readTodo(ctx)
        val l = TodoList.fromJson(me.id, saved?.optJSONObject("list"))
        l.purge()
        outbox.clear()
        saved?.optJSONArray("outbox")?.let { a -> for (i in 0 until a.length()) outbox += a.getJSONObject(i) }
        lastSync = saved?.optLong("lastSync") ?: 0L
        list = l
        publish()
        return l
    }

    private fun publish() {
        _rows.value = list?.visible() ?: emptyList()
        _waiting.value = outbox.size
    }

    private fun save(ctx: Context) {
        val l = list ?: return
        Store.writeTodo(ctx, JSONObject().put("list", l.toJson()).put("outbox", JSONArray(outbox)).put("lastSync", lastSync))
        publish()
    }

    /** Loads the saved list so the UI can show it. */
    fun load(ctx: Context) = synchronized(lock) { ensure(ctx); Unit }

    /** Called when the household is forgotten. */
    internal fun forget() = synchronized(lock) {
        list = null
        outbox.clear()
        lastSync = 0
        publish()
    }

    private fun queue(ctx: Context, payloads: List<JSONObject>, to: String? = null) {
        if (payloads.isEmpty()) return
        payloads.forEach { outbox += JSONObject().put("payload", it).put("to", to?.let { id -> JSONArray().put(id) } ?: JSONObject.NULL) }
        save(ctx)
    }

    // ---------- editing (main thread is fine: local only, then a background send) ----------

    private fun edit(ctx: Context, f: (TodoList) -> List<Todo.Record>) {
        synchronized(lock) {
            val l = ensure(ctx) ?: return
            val changed = f(l)
            if (changed.isEmpty()) return
            queue(ctx, Todo.opPayloads(changed))
        }
        TodoWorker.sendSoon(ctx)
    }

    fun add(ctx: Context, text: String) = edit(ctx) { it.add(text) }
    fun setText(ctx: Context, id: String, text: String) = edit(ctx) { it.setText(id, text) }
    fun setDone(ctx: Context, id: String, done: Boolean) = edit(ctx) { it.setDone(id, done) }
    fun remove(ctx: Context, id: String) = edit(ctx) { it.remove(listOf(id)) }
    fun clearDone(ctx: Context) = edit(ctx) { it.clearDone() }

    // ---------- network ----------

    /** Delivers the outbox. Throws on network errors (the rest stays queued). */
    fun flush(ctx: Context) = synchronized(sendLock) {
        val me = synchronized(lock) { ensure(ctx); Store.member.value } ?: return
        val h = Household(me)
        var roster: Map<String, Crypto.Device>? = null
        while (true) {
            val job = synchronized(lock) { outbox.firstOrNull() } ?: break
            val r = roster ?: h.rosterMap().also { roster = it }
            val to = job.optJSONArray("to")?.let { a -> (0 until a.length()).map { a.getString(it) } }
                ?: r.keys.filter { it != me.id }
            val left = to.toMutableList()
            for (id in to) {
                val d = r[id]
                if (d != null) {
                    try {
                        h.send(d, job.getJSONObject("payload"), "list")
                    } catch (e: RelayException) {
                        if (e.status == 429 || e.status >= 500 || e.status == 401) throw e
                        // Other 4xx: that device is gone or the item is refused. Don't retry forever.
                    }
                }
                left.remove(id)
                synchronized(lock) {
                    job.put("to", JSONArray(left))
                    save(ctx)
                }
            }
            synchronized(lock) {
                outbox.remove(job)
                save(ctx)
            }
        }
    }

    /** Opens one `list` item and merges it. Sync requests are answered by queueing snapshots. */
    private fun receive(ctx: Context, h: Household, raw: JSONObject, roster: Map<String, Crypto.Device>) {
        val (from, p) = try {
            h.openPayload(raw, roster)
        } catch (e: Exception) {
            Log.w(TAG, "list item rejected: ${e.javaClass.simpleName}")
            return
        }
        if (!Todo.isListPayload(p)) return
        synchronized(lock) {
            val l = ensure(ctx) ?: return
            when (p.getString("kind")) {
                "todo-sync" -> queue(ctx, l.snapshots(), from.id)
                "todo-op" -> if (l.apply(p.optJSONArray("items"), from.id)) save(ctx)
                "todo-snapshot" -> if (l.apply(p.optJSONArray("items"))) save(ctx)
            }
        }
    }

    /**
     * Fetches everything queued for this phone, merges it, acks it, asks the others for a snapshot if
     * this phone is new or was away too long, then sends the outbox. Throws on network errors.
     */
    fun pull(ctx: Context) {
        val me = synchronized(lock) { ensure(ctx); Store.member.value } ?: return
        val h = Household(me)
        var roster = h.rosterMap()
        var after = 0L
        while (true) {
            val page = h.listItems(after)
            for (raw in page.items) {
                if (raw.optString("from") !in roster) roster = runCatching { h.rosterMap() }.getOrDefault(roster)
                receive(ctx, h, raw, roster)
                after = raw.getLong("id")
            }
            if (!page.more) break
        }
        if (after > 0) h.ackList(after)
        synchronized(lock) {
            val stale = lastSync == 0L || System.currentTimeMillis() - lastSync > Todo.LIST_QUEUE_MS - 24 * 3600_000L
            lastSync = System.currentTimeMillis()
            if (stale) queue(ctx, listOf(Todo.syncPayload())) else save(ctx)
        }
        flush(ctx)
    }

    /** A `list` item pushed over the live socket. */
    fun onLive(ctx: Context, raw: JSONObject) {
        val me = Store.member.value ?: return
        val h = Household(me)
        runCatching {
            receive(ctx, h, raw, h.rosterMap())
            h.ackList(raw.getLong("id"))
            flush(ctx) // in case it was a sync request
        }
    }
}

/** Sends queued list changes, and checks for new ones about once an hour in the background. */
class TodoWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result = try {
        TodoSync.pull(applicationContext)
        Result.success()
    } catch (e: RelayException) {
        if (e.status == 401) Result.failure() else Result.retry()
    } catch (e: IOException) {
        Result.retry()
    }

    companion object {
        private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /** Sync once, as soon as there's a network. */
        fun sendSoon(ctx: Context) {
            val req = OneTimeWorkRequestBuilder<TodoWorker>()
                .setConstraints(online)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(ctx).enqueueUniqueWork("todo-now", ExistingWorkPolicy.REPLACE, req)
        }

        /** Hourly background check while this phone is in a household. */
        fun schedule(ctx: Context) {
            val req = PeriodicWorkRequestBuilder<TodoWorker>(1, TimeUnit.HOURS).setConstraints(online).build()
            WorkManager.getInstance(ctx).enqueueUniquePeriodicWork("todo-hourly", ExistingPeriodicWorkPolicy.KEEP, req)
        }

        fun cancel(ctx: Context) {
            WorkManager.getInstance(ctx).cancelUniqueWork("todo-hourly")
            WorkManager.getInstance(ctx).cancelUniqueWork("todo-now")
        }
    }
}
