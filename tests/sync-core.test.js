// Tests for sync-core.js, the "which version of a task wins" rules.
// Run with:  node --test tests/
// (Node's built-in test runner: nothing to install.)

const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../sync-core.js");

test("migrateTask fills missing fields only", () => {
  const t = C.migrateTask({ id: "a", text: "x", done: false, day: "2026-12-04" }, 3, "2026-12-04T10:00:00.000Z");
  assert.equal(t.position, 3);
  assert.equal(t.updatedAt, "2026-12-04T10:00:00.000Z");
  assert.equal(t.deleted, false);
  const u = C.migrateTask({ id: "b", position: 7, updatedAt: "X", deleted: true }, 0, "Y");
  assert.equal(u.position, 7);
  assert.equal(u.updatedAt, "X");
  assert.equal(u.deleted, true);
});

test("renumber stamps only moved tasks", () => {
  const a = { id: "a", position: 0, updatedAt: "old" };
  const b = { id: "b", position: 2, updatedAt: "old" };
  assert.deepEqual(C.renumber([a, b], "new"), ["b"]);
  assert.equal(a.updatedAt, "old");
  assert.equal(b.position, 1);
  assert.equal(b.updatedAt, "new");
});

test("toRow/fromRow round-trip", () => {
  const t = {
    id: "a", text: "hi", done: true, day: "2026-12-04", position: 1,
    createdAt: "2026-12-01", doneAt: "2026-12-04",
    updatedAt: "2026-12-04T10:00:00.000Z", deleted: false,
  };
  assert.deepEqual(C.fromRow(C.toRow(t)), t);
});

test("fromRow coerces a hand-edited row", () => {
  const t = C.fromRow({ id: 5, text: null, done: null, day: "2026-12-04", position: null, deleted: null, updated_at: "2026-12-04T10:00:00Z" });
  assert.equal(t.id, "5");
  assert.equal(t.text, "");
  assert.equal(t.done, false);
  assert.equal(t.position, 0);
  assert.equal(t.deleted, false);
});

test("mergePulled: newer row wins, newer local is requeued, new rows added", () => {
  const local = [
    { id: "a", text: "local-old", updatedAt: "2026-12-04T09:00:00.000Z" },
    { id: "b", text: "local-new", updatedAt: "2026-12-04T11:00:00.000Z" },
  ];
  const rows = [
    { id: "a", text: "server", updated_at: "2026-12-04T10:00:00.000Z" },
    { id: "b", text: "server", updated_at: "2026-12-04T10:00:00.000Z" },
    { id: "c", text: "new", updated_at: "2026-12-04T10:00:00.000Z" },
  ];
  const { tasks, requeue } = C.mergePulled(local, rows);
  const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
  assert.equal(byId.a.text, "server");
  assert.equal(byId.b.text, "local-new");
  assert.equal(byId.c.text, "new");
  assert.deepEqual(requeue, ["b"]);
});

test("mergePulled: later edit beats earlier delete, later delete beats earlier edit", () => {
  const local = [
    { id: "a", text: "edited", deleted: false, updatedAt: "2026-12-04T12:00:00.000Z" },
    { id: "b", text: "edited", deleted: false, updatedAt: "2026-12-04T09:00:00.000Z" },
  ];
  const rows = [
    { id: "a", deleted: true, updated_at: "2026-12-04T10:00:00.000Z" },
    { id: "b", deleted: true, updated_at: "2026-12-04T10:00:00.000Z" },
  ];
  const byId = Object.fromEntries(C.mergePulled(local, rows).tasks.map(t => [t.id, t]));
  assert.equal(byId.a.deleted, false);
  assert.equal(byId.b.deleted, true);
});

test("mergePulled compares times, not text (server writes +00:00)", () => {
  const local = [{ id: "a", text: "local", updatedAt: "2026-12-04T10:30:00.000Z" }];
  const rows = [{ id: "a", text: "server", updated_at: "2026-12-04T10:00:00+00:00" }];
  assert.equal(C.mergePulled(local, rows).tasks[0].text, "local");
});

test("latestCursor picks the max synced_at", () => {
  assert.equal(
    C.latestCursor([{ synced_at: "2026-12-04T10:00:00Z" }, { synced_at: "2026-12-04T11:00:00Z" }], "2026-12-04T09:00:00Z"),
    "2026-12-04T11:00:00Z"
  );
  assert.equal(C.latestCursor([], null), null);
});

test("settleOutbox keeps ids edited during the push", () => {
  const tasksById = { a: { updatedAt: "t1" }, b: { updatedAt: "t3" } };
  assert.deepEqual(C.settleOutbox(["a", "b"], ["a", "b", "c"], tasksById, { a: "t1", b: "t2" }), ["b", "c"]);
});

test("pruneTombstones drops only old, pushed tombstones", () => {
  const now = Date.parse("2026-12-04T00:00:00Z");
  const tasks = [
    { id: "old", deleted: true, updatedAt: "2026-10-01T00:00:00Z" },
    { id: "queued", deleted: true, updatedAt: "2026-10-01T00:00:00Z" },
    { id: "recent", deleted: true, updatedAt: "2026-12-01T00:00:00Z" },
    { id: "live", deleted: false, updatedAt: "2026-01-01T00:00:00Z" },
  ];
  assert.deepEqual(C.pruneTombstones(tasks, ["queued"], now).map(t => t.id), ["queued", "recent", "live"]);
});

test("ownership", () => {
  assert.equal(C.ownership("u1", "u1", 5), "same");
  assert.equal(C.ownership(null, "u1", 5), "adopt");
  assert.equal(C.ownership("u1", "u2", 0), "adopt");
  assert.equal(C.ownership("u1", "u2", 5), "ask");
});

// ---------- Fixes from the final review ----------

test("toRow cleans up blank fields so one bad task can't block uploads", () => {
  const row = C.toRow({ id: 7, text: undefined, done: undefined, day: "2026-12-04", position: undefined, updatedAt: "2026-12-04T10:00:00.000Z", deleted: undefined });
  assert.equal(row.id, "7");
  assert.equal(row.text, "");
  assert.equal(row.done, false);
  assert.equal(row.position, 0);
  assert.equal(row.deleted, false);
  assert.equal(row.created_at, null);
  assert.equal(row.done_at, null);
});

test("pullStart re-reads a few minutes before the cursor (catches late commits)", () => {
  assert.equal(C.pullStart(null), null);
  assert.equal(C.pullStart("2026-12-04T10:05:00.123456+00:00"), "2026-12-04T10:00:00.123Z");
});

test("nextPageFilter continues after the last row, even when many rows share one synced_at", () => {
  assert.equal(
    C.nextPageFilter({ synced_at: "2026-12-04T10:00:00.5+00:00", id: "abc" }),
    'synced_at.gt."2026-12-04T10:00:00.5+00:00",and(synced_at.eq."2026-12-04T10:00:00.5+00:00",id.gt."abc")'
  );
});

test("mergePulled is safe to repeat (re-reading the overlap changes nothing)", () => {
  const rows = [{ id: "a", text: "x", updated_at: "2026-12-04T10:00:00+00:00" }];
  const once = C.mergePulled([], rows).tasks;
  const twice = C.mergePulled(once, rows);
  assert.deepEqual(twice.tasks, once);
  assert.deepEqual(twice.requeue, []);
});
