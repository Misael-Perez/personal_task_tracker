// =============================================================
// Sync rules - the "pure" part of syncing with Supabase
//
// Nothing in here touches the page, localStorage or the network. These
// functions only take data and return data, which is what lets
// tests/sync-core.test.js check them with Node (no browser needed).
// sync.js does the actual talking to Supabase and calls these.
//
// Words used below:
//   task   - a task as the app keeps it: { id, text, done, day, position,
//            createdAt, doneAt, updatedAt, deleted }
//   row    - the same task as the database stores it (snake_case names)
//   outbox - ids of tasks changed on this device and not yet uploaded
//   cursor - the newest `synced_at` we've downloaded; next time we only
//            ask for rows changed after it
// =============================================================

(function () {
  // Timestamps arrive as text in two spellings ("...Z" from this app,
  // "...+00:00" from the database), so compare them as real times.
  const time = iso => (iso ? Date.parse(iso) : 0);

  // Tasks saved before syncing existed lack the new fields. Fill in only
  // what's missing; never overwrite a value that's already there.
  function migrateTask(task, index, nowIso) {
    if (typeof task.position !== "number") task.position = index;
    if (typeof task.updatedAt !== "string") task.updatedAt = nowIso;
    if (typeof task.deleted !== "boolean") task.deleted = false;
    return task;
  }

  // Give a day's tasks positions 0, 1, 2... in the order given. Only tasks
  // that actually moved count as changed (and need uploading).
  function renumber(dayTasks, nowIso) {
    const changed = [];
    dayTasks.forEach((t, i) => {
      if (t.position !== i) {
        t.position = i;
        t.updatedAt = nowIso;
        changed.push(t.id);
      }
    });
    return changed;
  }

  // App task -> database row. user_id is left out: the database fills it
  // in from whoever is signed in.
  // Blank fields are cleaned up here: the database refuses a row with a
  // missing required value, and one refused row would block every upload.
  function toRow(t) {
    return {
      id: String(t.id),
      text: String(t.text ?? ""),
      done: Boolean(t.done),
      day: String(t.day ?? ""),
      position: Number(t.position) || 0,
      created_at: t.createdAt ?? null,
      done_at: t.doneAt ?? null,
      updated_at: t.updatedAt,
      deleted: Boolean(t.deleted),
    };
  }

  // Database row -> app task. Rows can be edited by hand in the Table
  // Editor, so don't trust any field: fix up blanks instead of crashing.
  function fromRow(r) {
    return {
      id: String(r.id),
      text: String(r.text ?? ""),
      done: Boolean(r.done),
      day: String(r.day ?? r.created_at ?? ""),
      position: Number(r.position) || 0,
      createdAt: r.created_at ?? null,
      doneAt: r.done_at ?? null,
      updatedAt: r.updated_at,
      deleted: Boolean(r.deleted),
    };
  }

  // Combine downloaded rows with this device's tasks. For each task the
  // most recently changed version wins. If ours is newer, keep it and
  // list its id in `requeue` so it gets uploaded again.
  function mergePulled(localTasks, rows) {
    const byId = new Map(localTasks.map(t => [t.id, { ...t }]));
    const requeue = [];
    for (const row of rows) {
      const incoming = fromRow(row);
      const mine = byId.get(incoming.id);
      if (mine && time(mine.updatedAt) > time(incoming.updatedAt)) {
        requeue.push(mine.id);
      } else {
        byId.set(incoming.id, incoming);
      }
    }
    return { tasks: [...byId.values()], requeue };
  }

  // The newest synced_at among the rows (or the old cursor if none newer).
  function latestCursor(rows, current) {
    let best = current ?? null;
    for (const r of rows) {
      if (r.synced_at && time(r.synced_at) > time(best)) best = r.synced_at;
    }
    return best;
  }

  // Where a download starts: a few minutes BEFORE the cursor. Two devices
  // saving at the same moment can finish in a different order than they
  // started, so a row stamped just before the cursor may only become
  // visible after we've moved past it. Re-reading a few minutes is cheap
  // (mergePulled is safe to repeat) and catches those.
  const OVERLAP_MS = 5 * 60 * 1000;
  function pullStart(cursor) {
    return cursor ? new Date(time(cursor) - OVERLAP_MS).toISOString() : null;
  }

  // Downloads come a page at a time, sorted by (synced_at, id). Everything
  // uploaded together gets the SAME synced_at, so "after this time" alone
  // could skip the rest of a big batch. The next page starts after the
  // last row's time AND id. (Values are quoted: they contain ":" and "+".)
  function nextPageFilter(lastRow) {
    const at = `"${lastRow.synced_at}"`;
    const id = `"${String(lastRow.id).replace(/["\\]/g, "\\$&")}"`;
    return `synced_at.gt.${at},and(synced_at.eq.${at},id.gt.${id})`;
  }

  // After an upload succeeds, take the uploaded ids out of the outbox,
  // except any task that was changed again while the upload was running
  // (its updatedAt no longer matches what we sent): that one still needs
  // another upload.
  function settleOutbox(pushedIds, outboxNow, tasksById, pushedStamps) {
    const done = new Set(
      pushedIds.filter(id => tasksById[id] && tasksById[id].updatedAt === pushedStamps[id])
    );
    return outboxNow.filter(id => !done.has(id));
  }

  // Deleted tasks are kept (marked deleted) so other devices hear about
  // the delete. After a while, and once uploaded, they can go for good.
  function pruneTombstones(tasks, outboxIds, nowMs, maxAgeDays = 30) {
    const queued = new Set(outboxIds);
    const cutoff = nowMs - maxAgeDays * 24 * 60 * 60 * 1000;
    return tasks.filter(t => !(t.deleted && !queued.has(t.id) && time(t.updatedAt) < cutoff));
  }

  // Who do the tasks on this device belong to, now that `userId` signed in?
  //   "same"  - they're already this account's
  //   "adopt" - nobody's yet (or there are none): upload them to this account
  //   "ask"   - another account's tasks are here: ask before mixing them in
  function ownership(storedOwner, userId, localTaskCount) {
    if (storedOwner === userId) return "same";
    if (!storedOwner || localTaskCount === 0) return "adopt";
    return "ask";
  }

  const SyncCore = {
    migrateTask, renumber, toRow, fromRow, mergePulled,
    latestCursor, pullStart, nextPageFilter, settleOutbox, pruneTombstones, ownership,
  };
  globalThis.SyncCore = SyncCore;
  if (typeof module !== "undefined") module.exports = SyncCore;
})();
