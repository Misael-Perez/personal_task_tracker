# Supabase Task Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Optional email+password accounts that sync tasks between devices through Supabase, while the app keeps working offline from localStorage.

**Architecture:** Pure merge/outbox logic lives in `sync-core.js` (no DOM, no network; unit-tested with Node's built-in runner). `sync.js` owns the Supabase client, auth, the sync loop and the Account UI. `app.js` gains task fields (`position`, `updatedAt`, `deleted`) and tells `Sync` which tasks changed. The database enforces per-user access (RLS) and "newest `updated_at` wins".

**Tech Stack:** Plain HTML/CSS/JS (no build step), `@supabase/supabase-js` 2.119.0 UMD bundle vendored in the repo, Postgres (Supabase), Node 23 `node --test` for unit tests.

**Spec:** `docs/superpowers/specs/2026-12-04-supabase-sync-design.md`

## Global Constraints

- No build step, no npm dependencies in the app. Scripts load with `<script defer>` in `index.html`.
- Supabase URL `https://pfbsylmimdzebbiczuon.supabase.co`, publishable key `sb_publishable_OL77imuNnfEwhmK96rHEnQ_1xXMj4Hf`. Never put a `sb_secret_` key or DB password in the repo.
- Must not depend on any particular host; test on `http://localhost:8000`.
- Signed out = the app behaves exactly as today.
- Never lose a task: when unsure, keep data (a task reappearing is acceptable).
- Only tasks sync; settings/unlocks/weather stay per device.
- Match the existing code style: plain-language comments explaining *why*, for a reader new to backends.
- localStorage keys: tasks stay at `tasks.v1`; new keys `sync.outbox` (JSON array of ids), `sync.cursor` (ISO string), `sync.owner` (user id string).

## Review Focus

1. Same task edited on two devices while one is offline → after both sync, both devices show the version with the newer `updatedAt` (Task 1 merge tests + Task 2 trigger check).
2. Task deleted on one device, edited later on another offline → the later edit wins and the task reappears; deleted earlier-edit loses and stays deleted (Task 1 tests).
3. Push fails mid-way (offline, project paused, 5xx) → outbox unchanged, retried next trigger; a task edited *during* a push stays in the outbox (Task 1 `settleOutbox` test, Task 4 manual check).
4. Home-screen app and a Safari tab open at once → both read the outbox/cursor fresh from localStorage each sync (never a stale in-memory copy), so neither drops the other's queued ids (Task 4).
5. A pulled row with null/missing fields (hand-edited in Table Editor) → coerced like `load()` does, never crashes render (Task 1 `fromRow` test).

---

### Task 1: Pure sync logic (`sync-core.js`)

**Files:**
- Create: `sync-core.js`
- Test: `tests/sync-core.test.js`

**Interfaces:**
- Produces (global `SyncCore` in the browser; `module.exports` in Node — end the file with `if (typeof module !== "undefined") module.exports = SyncCore;`):
  - `migrateTask(task, index, nowIso) -> task` — fills missing `position` (= index), `updatedAt` (= nowIso), `deleted` (= false); leaves existing values alone.
  - `renumber(dayTasks, nowIso) -> string[]` — sets `position = i` for each task in the given order; for tasks whose position changed also sets `updatedAt = nowIso`; returns their ids.
  - `toRow(task) -> { id, text, done, day, position, created_at, done_at, updated_at, deleted }` (no `user_id`; the DB default fills it).
  - `fromRow(row) -> task` — reverse of `toRow`; coerces `id`/`text` to strings (null → `""`), `done`/`deleted` to booleans (null → false), `position` to a number (null → 0), `day` = `row.day ?? row.created_at ?? ""`.
  - `mergePulled(localTasks, rows) -> { tasks, requeue }` — new array, inputs not mutated. Per row: no local copy → add; local `updatedAt` strictly newer → keep local and add id to `requeue`; otherwise (row newer or equal) → take the row.
  - `latestCursor(rows, current) -> string|null` — max of `current` and every row's `synced_at` (compare as Date).
  - `settleOutbox(pushedIds, outboxNow, tasksById, pushedStamps) -> string[]` — returns `outboxNow` minus each pushed id whose task's current `updatedAt` still equals `pushedStamps[id]` (the value sent). An id edited again during the push stays queued.
  - `pruneTombstones(tasks, outboxIds, nowMs, maxAgeDays = 30) -> tasks` — drops `deleted` tasks not in the outbox whose `updatedAt` is older than maxAgeDays.
  - `ownership(storedOwner, userId, localTaskCount) -> "same" | "adopt" | "ask"` — `"same"` if storedOwner === userId; `"adopt"` if storedOwner is null/empty, or if localTaskCount === 0; else `"ask"`.

- [ ] **Step 1: Write the failing tests** in `tests/sync-core.test.js` using `node:test` and `node:assert/strict`, `const C = require("../sync-core.js")`:

```js
test("migrateTask fills missing fields only", () => {
  const t = C.migrateTask({ id: "a", text: "x", done: false, day: "2026-12-04" }, 3, "2026-12-04T10:00:00.000Z");
  assert.equal(t.position, 3); assert.equal(t.updatedAt, "2026-12-04T10:00:00.000Z"); assert.equal(t.deleted, false);
  const u = C.migrateTask({ id: "b", position: 7, updatedAt: "X", deleted: true }, 0, "Y");
  assert.equal(u.position, 7); assert.equal(u.updatedAt, "X"); assert.equal(u.deleted, true);
});
test("renumber stamps only moved tasks", () => {
  const a = { id: "a", position: 0, updatedAt: "old" }, b = { id: "b", position: 2, updatedAt: "old" };
  assert.deepEqual(C.renumber([a, b], "new"), ["b"]);
  assert.equal(a.updatedAt, "old"); assert.equal(b.position, 1); assert.equal(b.updatedAt, "new");
});
test("toRow/fromRow round-trip", () => {
  const t = { id: "a", text: "hi", done: true, day: "2026-12-04", position: 1, createdAt: "2026-12-01", doneAt: "2026-12-04", updatedAt: "2026-12-04T10:00:00.000Z", deleted: false };
  assert.deepEqual(C.fromRow(C.toRow(t)), t);
});
test("fromRow coerces a hand-edited row", () => {
  const t = C.fromRow({ id: 5, text: null, done: null, day: "2026-12-04", position: null, deleted: null, updated_at: "2026-12-04T10:00:00Z" });
  assert.equal(t.id, "5"); assert.equal(t.text, ""); assert.equal(t.done, false); assert.equal(t.position, 0); assert.equal(t.deleted, false);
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
  assert.equal(byId.a.text, "server"); assert.equal(byId.b.text, "local-new"); assert.equal(byId.c.text, "new");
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
  assert.equal(byId.a.deleted, false); assert.equal(byId.b.deleted, true);
});
test("latestCursor picks the max synced_at", () => {
  assert.equal(C.latestCursor([{ synced_at: "2026-12-04T10:00:00Z" }, { synced_at: "2026-12-04T11:00:00Z" }], "2026-12-04T09:00:00Z"), "2026-12-04T11:00:00Z");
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
```

- [ ] **Step 2: Run to verify they fail**
Run: `node --test tests/`
Expected: FAIL, `Cannot find module '../sync-core.js'`

- [ ] **Step 3: Implement `sync-core.js`** with the signatures above. Wrap in an IIFE assigning `const SyncCore = {...}` (also `globalThis.SyncCore`). Compare timestamps with `Date.parse`, not string comparison (server returns `+00:00`, client writes `Z`). `mergePulled` copies, never mutates its inputs.

- [ ] **Step 4: Run to verify they pass**
Run: `node --test tests/`
Expected: all tests pass, 0 failures.

- [ ] **Step 5: Commit**
```bash
git add sync-core.js tests/sync-core.test.js
git commit -m "feat: pure sync logic for Supabase task sync"
```

---

### Task 2: Database script (`supabase/schema.sql`)

**Files:**
- Create: `supabase/schema.sql`

**Interfaces:**
- Produces: table `public.tasks` with columns exactly as the spec's table (`user_id uuid not null default auth.uid() references auth.users on delete cascade`, `id text`, `text text not null default ''`, `done boolean not null default false`, `day text not null`, `position double precision not null default 0`, `created_at text`, `done_at text`, `updated_at timestamptz not null`, `deleted boolean not null default false`, `synced_at timestamptz not null default now()`), `primary key (user_id, id)`, index on `(user_id, synced_at)`.

- [ ] **Step 1: Write the script.** Contents, in order, each with a plain-language comment:
  1. `create table if not exists public.tasks (...)` as above.
  2. `alter table public.tasks enable row level security;` and three policies `for select / insert / update to authenticated` using `(select auth.uid()) = user_id` (insert: `with check`; update: `using` + `with check`). No delete policy.
  3. Function `public.tasks_before_write()` (`language plpgsql`, `security invoker`, `set search_path = ''`) used by a `before insert or update` trigger: always `new.synced_at := now()`; on UPDATE, if `new.updated_at < old.updated_at` then return `old` with `synced_at` set to `now()` (keeps the newer row, but bumps the cursor so the pusher pulls it back).
  4. Script is re-runnable (`if not exists`, `create or replace`, `drop policy if exists`/`drop trigger if exists` before creating).

- [ ] **Step 2: Have the owner run it** in Supabase → SQL Editor (paste whole file, Run). Expected: "Success. No rows returned".

- [ ] **Step 3: Verify in the SQL Editor** (owner pastes; runs as the `postgres` role, which bypasses RLS):
```sql
select relrowsecurity from pg_class where relname = 'tasks';          -- expect: true
select policyname, cmd from pg_policies where tablename = 'tasks';     -- expect: 3 rows: SELECT, INSERT, UPDATE
```
The newest-wins trigger is exercised end-to-end in Task 6.

- [ ] **Step 4: Commit**
```bash
git add supabase/schema.sql
git commit -m "feat: Supabase tasks table, RLS policies, newest-wins trigger"
```

---

### Task 3: Task fields, ordering and tombstones in `app.js`

**Files:**
- Modify: `app.js` (`load()` ~31-56, `carryOverUnfinished()` ~88-99, `visibleTasks()` ~122, `setVisibleOrder()` ~129, `addTask/toggleTask/deleteTask/editTask` ~143-195, `moveTask()` ~607, week dots ~416)
- Modify: `index.html` (add `<script src="sync-core.js" defer>` before `app.js`)

**Interfaces:**
- Consumes: `SyncCore.migrateTask`, `SyncCore.renumber` (Task 1).
- Produces: `function markChanged(ids: string[])` in `app.js` — stamps nothing itself; forwards to `window.Sync?.markChanged(ids)` (Sync doesn't exist until Task 4, so this is a no-op until then). Every mutation path calls it with the ids it changed. Also `function nowIso()` returning `new Date().toISOString()`.

- [ ] **Step 1: `load()`** — after the existing per-task fixes, call `SyncCore.migrateTask(t, index, nowIso())` for each task (index = current array position, which is today's order).
- [ ] **Step 2: Hide tombstones** — `visibleTasks()` returns `tasks.filter(t => t.day === selectedDay && !t.deleted).sort((a, b) => a.position - b.position)`; the week-dot check at ~416 and `carryOverUnfinished()` skip `deleted`; `editTask`'s `find` ignores deleted.
- [ ] **Step 3: Ordering** — `setVisibleOrder(visible)` keeps its array logic and then calls `SyncCore.renumber(visible, nowIso())`, passing the returned ids to `markChanged`.
- [ ] **Step 4: Mutations** — `addTask` sets `updatedAt`/`deleted:false` on the new task and marks it; `toggleTask` and `editTask` set `updatedAt = nowIso()` on the task and mark it; `deleteTask` sets `deleted = true`, `updatedAt = nowIso()` instead of filtering it out, and marks it; `carryOverUnfinished` stamps and marks each moved task.
- [ ] **Step 5: Verify in the browser.** Create `.claude/launch.json` with a config `"tasks"`: `python3 -m http.server 8000`, port 8000; start it with the preview tool. With existing tasks in localStorage: reload → tasks keep their order; add, check, drag, edit and delete tasks, reload after each → state persists, deleted task is gone from the list and from the week dots; `JSON.parse(localStorage["tasks.v1"])` shows the deleted task with `deleted: true` and every task with `position`/`updatedAt`. No console errors.
- [ ] **Step 6: Run unit tests** — `node --test tests/` still passes.
- [ ] **Step 7: Commit**
```bash
git add app.js index.html .claude/launch.json
git commit -m "feat: task positions, timestamps and soft delete for sync"
```

---

### Task 4: Supabase client, auth and sync loop (`sync.js`)

**Files:**
- Create: `vendor/supabase.js` (the UMD bundle from `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js` — **ask the owner before downloading**; add a header comment with the version and source URL)
- Create: `sync.js`
- Modify: `index.html` (script order: `vendor/supabase.js`, `sync-core.js`, `characters.js`, `app.js`, `sync.js`)
- Modify: `sw.js` (add `./vendor/supabase.js`, `./sync-core.js`, `./sync.js` to `FILES`; `CACHE = "tasks-v5"`)

**Interfaces:**
- Consumes: app.js globals `tasks` (reassignable `let`), `save()`, `render()`, `carryOverUnfinished()`, `STORAGE_KEY`; `SyncCore.*` (Task 1).
- Produces global `Sync`:
  - `Sync.markChanged(ids: string[]) -> void` — adds ids to `sync.outbox` (read-modify-write localStorage each call) and schedules a sync in 1500 ms (debounced).
  - `Sync.syncNow() -> Promise<void>` — no-op if signed out or a sync is running.
  - `Sync.signIn(email, password) -> Promise<{ error?: string }>`, `Sync.signUp(email, password) -> Promise<{ error?: string, needsConfirm?: boolean }>`, `Sync.signOut({ force?: boolean }) -> Promise<{ blocked?: boolean }>` (`blocked` = outbox couldn't be pushed and `force` was false).
  - `Sync.onStatus(cb: (s: { signedIn: boolean, email?: string, state: "synced" | "syncing" | "offline" | "error", lastSyncedAt?: Date }) => void)`.
  - `Sync.resolveOwnership(choice: "keep" | "discard") -> Promise<void>` — answers the "ask" case.
  - `Sync.onOwnershipQuestion(cb: () => void)` — fired when `ownership()` returns `"ask"`.

- [ ] **Step 1: Client** — `supabase.createClient(URL, PUBLISHABLE_KEY)` (defaults persist the session in localStorage and refresh it).
- [ ] **Step 2: Sync loop `syncNow()`** — push: read outbox fresh, snapshot `{id: updatedAt}`, `upsert(rows, { onConflict: "user_id,id" })` of `toRow` for those ids (skip ids with no local task); on success write `settleOutbox(...)` back. Pull: `select * where synced_at > cursor order by synced_at` (no filter when cursor is null); `mergePulled`, add `requeue` to outbox, `latestCursor` → `sync.cursor`; `pruneTombstones`; assign `tasks`, `save()`, `render()` (skip render while dragging/editing, like the `storage` listener). After the first successful pull of the page load, call `carryOverUnfinished()`. Any thrown/returned error: leave outbox and cursor untouched, status `offline` if `!navigator.onLine` else `error`.
- [ ] **Step 3: Triggers** — page load (after session restore), `visibilitychange` to visible, `online` event, and the `markChanged` debounce.
- [ ] **Step 4: Auth state** — on `SIGNED_IN`/initial session: run `ownership(sync.owner, user.id, count of non-deleted tasks)`; `"adopt"` → put every local task id in the outbox, set `sync.owner`, sync; `"same"` → sync; `"ask"` → fire `onOwnershipQuestion` and don't sync until `resolveOwnership` (`keep` → adopt; `discard` → clear tasks, outbox, cursor, then adopt). On `SIGNED_OUT` that the user did **not** start: keep everything (spec "Session ending on its own"). Deliberate `signOut`: try `syncNow()`; if outbox still non-empty and not `force`, return `{ blocked: true }`; otherwise `auth.signOut()`, then clear `tasks` (save + render), `sync.outbox`, `sync.cursor`, `sync.owner`.
- [ ] **Step 5: Carry-over timing** — app.js's own calls to `carryOverUnfinished()` at startup and new-day must be skipped while `Sync` reports signed-in and no pull has succeeded yet (expose `Sync.readyForCarryOver() -> boolean`; true when signed out or after first pull).
- [ ] **Step 6: Verify** — `node --test tests/` passes; in the browser preview with no account, the app behaves as in Task 3 and the console has no errors; Network tab shows no Supabase requests while signed out.
- [ ] **Step 7: Commit**
```bash
git add vendor/supabase.js sync.js index.html sw.js app.js
git commit -m "feat: Supabase client, auth and offline-first sync loop"
```

---

### Task 5: Account section in Settings

**Files:**
- Modify: `index.html` (inside `#settings-panel`, above `#settings-reset`)
- Modify: `style.css`
- Modify: `sync.js` (UI wiring at the bottom, in its own commented section)

**Interfaces:**
- Consumes: `Sync.*` from Task 4.

- [ ] **Step 1: Markup** — a section titled "Account". Signed out: email input (`type=email autocomplete=username`), password (`type=password autocomplete=current-password`, minlength 6), buttons "Sign in" and "Create account", note "Optional — the app works without an account. Signing in keeps your tasks in sync across devices." Signed in: "Signed in as {email}", status line, "Sign out" button. A hidden ownership prompt: "This device has tasks from another account. Add them to this account, or remove them from this device?" with buttons "Add them" / "Remove them".
- [ ] **Step 2: Copy for states/errors** — status: "Synced just now" / "Synced {n} min ago" / "Syncing…" / "Offline — changes will sync later" / "Can't reach the server — will retry". Errors: invalid credentials → "Wrong email or password."; email not confirmed → "Check your email and tap the confirmation link, then sign in here."; sign-up success needing confirmation → same confirm message; anything else → "Something went wrong: {message}". Blocked sign-out → `confirm("Some changes haven't synced yet and will be lost if you sign out now. Sign out anyway?")` → `signOut({ force: true })`.
- [ ] **Step 3: Style** to match the existing settings rows (reuse their classes/CSS variables; works in light and dark).
- [ ] **Step 4: Verify in the browser preview** — panel shows the signed-out form; wrong password shows the plain-language error (needs Task 2 done); layout fine at 375px width and in dark mode; no console errors.
- [ ] **Step 5: Commit**
```bash
git add index.html style.css sync.js
git commit -m "feat: Account section in Settings for sign-in and sync status"
```

---

### Task 6: End-to-end check against the real Supabase project

**Files:** none (fix-ups only if something fails, committed with a message naming the bug).

- [ ] **Step 1: Owner setup** — Authentication → URL Configuration → Site URL `http://localhost:8000`.
- [ ] **Step 2: First sign-in uploads local tasks** — in the preview (has local tasks): Create account → confirm via email → Sign in. Expected: status "Synced just now"; Table Editor shows one row per local task with the owner's `user_id`.
- [ ] **Step 3: Second device** — open a second, isolated browser context (fresh tab profile/incognito) at localhost, sign in to the same account. Expected: same tasks, same order.
- [ ] **Step 4: Newest wins (Review Focus 1)** — in context A go offline (DevTools offline or stop network), edit task X to "A-edit"; in B edit X to "B-edit" (later). Bring A online. Expected: both show "B-edit"; the row's `updated_at` is B's.
- [ ] **Step 5: Delete propagates** — delete a task in B; foreground A. Expected: gone in A; row has `deleted = true`.
- [ ] **Step 6: Offline queue (Review Focus 3)** — offline in A, add two tasks, reload A while still offline (tasks still there), go online. Expected: rows appear in the Table Editor.
- [ ] **Step 7: Isolation** — create a second account in context B. Expected: empty list; Table Editor shows rows under two different `user_id`s; B never sees A's tasks.
- [ ] **Step 8: Sign-out** — Sign out in A. Expected: list empty, signed-out form shown; signing back in restores the tasks.
- [ ] **Step 9: Commit any fixes; final `node --test tests/` pass.**
