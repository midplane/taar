package dev.midplane.taar

import dev.midplane.taar.core.Todo
import dev.midplane.taar.core.TodoList
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The to-do merge rules against fixtures/todo-merge.json, shared with relay/scripts/list.test.mjs. */
class TodoMergeTest {
    private val root = File(System.getProperty("taar.root") ?: "../..")
    private val fx = JSONObject(File(root, "fixtures/todo-merge.json").readText())
    private val a = fx.getJSONObject("devices").getString("A")
    private val b = fx.getJSONObject("devices").getString("B")
    private val id1 = "item1iiiiiiiiiiiiiiiii"

    private fun records(l: TodoList) = l.records.values.sortedBy { it.id }.map { it.toJson().toString() }
    private fun expected(arr: JSONArray) = (0 until arr.length()).map { Todo.parse(arr.getJSONObject(it))!!.toJson().toString() }

    @Test
    fun fixtureCases() {
        val cases = fx.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val batches = c.getJSONArray("batches").let { arr -> (0 until arr.length()).map { arr.getJSONArray(it) } }
            val orders = batches.indices.map { batches.drop(it) + batches.take(it) } + listOf(batches.reversed())
            for (order in orders) {
                val l = TodoList(a)
                order.forEach { l.apply(it) }
                assertEquals(c.getString("name"), expected(c.getJSONArray("expect")), records(l))
            }
        }
    }

    @Test
    fun invalidRecordsAreRejected() {
        val inv = fx.getJSONArray("invalid")
        for (i in 0 until inv.length()) {
            val c = inv.getJSONObject(i)
            val sender = c.optString("sender").ifEmpty { null }
            assertNull(c.getString("why"), Todo.parse(c.getJSONObject("record"), sender))
            assertFalse(c.getString("why"), TodoList(a).apply(JSONArray().put(c.getJSONObject("record")), sender))
        }
    }

    @Test
    fun twoDevicesConverge() {
        val l1 = TodoList(a) { 1000 }
        val l2 = TodoList(b) { 1000 }
        val add = l1.add("  Milk ", id1)
        l2.apply(Todo.opPayloads(add)[0].getJSONArray("items"), a)
        val e1 = l1.setText(id1, "Milk, 2 litres")
        val e2 = l2.setDone(id1, true)
        assertTrue(e1[0].text!!.clock > add[0].text!!.clock)
        l1.apply(Todo.opPayloads(e2)[0].getJSONArray("items"), b)
        l2.apply(Todo.opPayloads(e1)[0].getJSONArray("items"), a)
        assertEquals(l1.visible(), l2.visible())
        assertEquals("Milk, 2 litres", l1.visible()[0].text)
        assertTrue(l1.visible()[0].done)
    }

    @Test
    fun deleteWinsAndOrdering() {
        val l = TodoList(a)
        l.add("One", "item1iiiiiiiiiiiiiiiii")
        l.add("Two", "item2iiiiiiiiiiiiiiiii")
        l.add("Three", "item3iiiiiiiiiiiiiiiii")
        l.setDone("item1iiiiiiiiiiiiiiiii", true)
        assertEquals(listOf("Three", "Two", "One"), l.visible().map { it.text })
        l.remove(listOf("item2iiiiiiiiiiiiiiiii"))
        assertTrue(l.setText("item2iiiiiiiiiiiiiiiii", "Back?").isEmpty())
        assertEquals(1, l.clearDone().size)
        assertEquals(listOf("Three"), l.visible().map { it.text })
    }

    @Test
    fun snapshotsSplitAndPurge() {
        var t = 1_000_000L
        val l = TodoList(a) { t }
        repeat(300) { l.add("x".repeat(400), "item" + it.toString().padStart(4, '0') + "x".repeat(14)) }
        l.add("Gone", "itemgonexxxxxxxxxxxxxx")
        l.remove(listOf("itemgonexxxxxxxxxxxxxx"))
        t += Todo.TOMBSTONE_TTL_MS + 10_000
        val snaps = l.snapshots()
        assertTrue(snaps.size > 1)
        snaps.forEach { assertTrue(it.toString().length < 48_000) }
        val other = TodoList(b)
        snaps.forEach { other.apply(it.getJSONArray("items")) }
        assertEquals(300, other.visible().size)
        assertNull(other.records["itemgonexxxxxxxxxxxxxx"])
    }

    @Test
    fun roundTrip() {
        val l = TodoList(a)
        l.add("Milk", id1)
        val back = TodoList.fromJson(a, JSONObject(l.toJson().toString()))
        assertEquals(l.visible(), back.visible())
        assertEquals(l.maxClock, back.maxClock)
    }
}
