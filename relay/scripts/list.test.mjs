// The to-do merge rules against the shared fixture, plus the TodoList edit helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TodoList, validRecord, opPayloads, TOMBSTONE_TTL_MS, MAX_OP_ITEMS } from "../public/js/list.js";

const fx = JSON.parse(readFileSync(new URL("../../fixtures/todo-merge.json", import.meta.url), "utf8"));
const A = fx.devices.A;
const B = fx.devices.B;
const sorted = (list) => [...list.records.values()].sort((a, b) => (a.id < b.id ? -1 : 1));

for (const c of fx.cases) {
  test(`merge: ${c.name}`, () => {
    const orders = [];
    for (let i = 0; i < c.batches.length; i++) orders.push([...c.batches.slice(i), ...c.batches.slice(0, i)]);
    orders.push([...c.batches].reverse());
    for (const order of orders) {
      const list = new TodoList(A);
      for (const batch of order) list.apply(batch);
      assert.deepEqual(sorted(list), c.expect);
    }
  });
}

test("invalid records are skipped", () => {
  for (const { why, record, sender } of fx.invalid) {
    assert.equal(validRecord(record, sender), false, why);
    const list = new TodoList(A);
    assert.equal(list.apply([record], sender), false, why);
  }
});

test("two devices editing converge", () => {
  let t = 1000;
  const now = () => t;
  const a = new TodoList(A, { now });
  const b = new TodoList(B, { now });
  const add = a.add("  Milk ", "item1iiiiiiiiiiiiiiiii");
  b.apply(add, A);
  t = 1000; // same wall time on both: the clock still moves forward
  const e1 = a.setText("item1iiiiiiiiiiiiiiiii", "Milk, 2 litres");
  const e2 = b.setDone("item1iiiiiiiiiiiiiiiii", true);
  assert.ok(e1[0].text[1] > add[0].text[1]);
  a.apply(e2, B);
  b.apply(e1, A);
  assert.deepEqual(a.visible(), b.visible());
  assert.equal(a.visible()[0].text, "Milk, 2 litres");
  assert.equal(a.visible()[0].done, true);
});

test("a device's clock passes every clock it has seen", () => {
  const a = new TodoList(A, { now: () => 10 });
  a.apply([{ id: "item1iiiiiiiiiiiiiiiii", created: 5, text: ["Milk", 5_000, B] }]);
  const [r] = a.setText("item1iiiiiiiiiiiiiiiii", "Bread");
  assert.equal(r.text[1], 5_001);
  assert.equal(a.visible()[0].text, "Bread");
});

test("delete, clear done, ordering", () => {
  const a = new TodoList(A);
  a.add("One", "item1iiiiiiiiiiiiiiiii");
  a.add("Two", "item2iiiiiiiiiiiiiiiii");
  a.add("Three", "item3iiiiiiiiiiiiiiiii");
  a.setDone("item1iiiiiiiiiiiiiiiii", true);
  assert.deepEqual(a.visible().map((r) => r.text), ["Three", "Two", "One"]);
  a.remove(["item2iiiiiiiiiiiiiiiii"]);
  assert.deepEqual(a.setText("item2iiiiiiiiiiiiiiiii", "Back?"), []);
  assert.equal(a.clearDone().length, 1);
  assert.deepEqual(a.visible().map((r) => r.text), ["Three"]);
  assert.throws(() => a.add("   ", "item4iiiiiiiiiiiiiiiii"));
});

test("old tombstones are purged; snapshots carry everything else", () => {
  let t = 1_000_000;
  const a = new TodoList(A, { now: () => t });
  a.add("Keep", "item1iiiiiiiiiiiiiiiii");
  a.add("Gone", "item2iiiiiiiiiiiiiiiii");
  a.remove(["item2iiiiiiiiiiiiiiiii"]);
  t += TOMBSTONE_TTL_MS + 10;
  const snaps = a.snapshots();
  assert.equal(snaps.length, 1);
  assert.deepEqual(snaps[0].items.map((r) => r.id), ["item1iiiiiiiiiiiiiiiii"]);
});

test("large lists split into several snapshots and ops", () => {
  const a = new TodoList(A);
  const ids = [];
  for (let i = 0; i < 300; i++) {
    const id = `item${String(i).padStart(4, "0")}${"x".repeat(14)}`;
    ids.push(id);
    a.add("x".repeat(400), id);
  }
  const snaps = a.snapshots();
  assert.ok(snaps.length > 1);
  for (const s of snaps) assert.ok(JSON.stringify(s).length < 48_000);
  const b = new TodoList(B);
  for (const s of snaps) b.apply(s.items);
  assert.equal(b.visible().length, 300);
  const ops = opPayloads(a.remove(ids));
  assert.equal(ops.length, Math.ceil(300 / MAX_OP_ITEMS));
});

test("state survives a round trip through JSON", () => {
  const a = new TodoList(A);
  a.add("Milk", "item1iiiiiiiiiiiiiiiii");
  const b = TodoList.fromJSON(A, JSON.parse(JSON.stringify(a)));
  assert.deepEqual(b.visible(), a.visible());
  assert.equal(b.maxClock, a.maxClock);
});
