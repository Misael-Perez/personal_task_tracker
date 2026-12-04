// =============================================================
// Sync - accounts and keeping tasks the same on all your devices
//
// The app still saves everything in localStorage first, exactly as
// before. This file adds, when you're signed in:
//   push: upload tasks changed on this device (the "outbox")
//   pull: download tasks changed elsewhere since last time (the "cursor")
// The rules for which version of a task wins live in sync-core.js.
//
// A sync runs: when the app opens, when it comes back to the front,
// when the internet comes back, and shortly after you change a task.
// If it fails (offline, server asleep), nothing is lost: the outbox
// just waits for the next try.
//
// Signed out, none of this runs and the app works as it always did.
// =============================================================

const SUPABASE_URL = "https://pfbsylmimdzebbiczuon.supabase.co";
// The "publishable" key is meant to be public: it only identifies the
// project. What keeps your tasks private is the database's row-level
// security (supabase/schema.sql). Never put the SECRET key here.
const SUPABASE_KEY = "sb_publishable_OL77imuNnfEwhmK96rHEnQ_1xXMj4Hf";

const Sync = (function () {
  // localStorage keys
  const OUTBOX_KEY = "sync.outbox"; // ids of tasks not uploaded yet
  const CURSOR_KEY = "sync.cursor"; // newest synced_at downloaded so far
  const OWNER_KEY = "sync.owner";   // which account the tasks here belong to

  const SYNC_DELAY_MS = 1500;  // wait this long after a change, to batch quick edits
  const PAGE_SIZE = 1000;      // rows per download request

  // window.supabase comes from vendor/supabase.js. If it failed to load,
  // sync is simply off and the app keeps working locally.
  const client = window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;

  let user = null;            // the signed-in account, or null
  let authKnown = !client;    // have we heard whether someone is signed in?
  let pulledOnce = false;     // has a download succeeded since the page opened?
  let waitingForAnswer = false; // the "tasks from another account" question is open
  let current = null;         // the sync in progress (a Promise), if any
  let again = false;          // something changed during a sync: run another
  let timer = null;

  let status = { signedIn: false, state: "synced" };
  const statusListeners = [];
  const ownershipListeners = [];

  // ---------- Small storage helpers ----------
  // Always read these fresh from localStorage: the home-screen app and a
  // Safari tab can both be open, and each must see the other's changes.
  function readList(key) {
    try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; }
  }
  function readText(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function write(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
    } catch {}
  }
  function addToOutbox(ids) {
    if (!ids.length) return;
    write(OUTBOX_KEY, [...new Set([...readList(OUTBOX_KEY), ...ids])]);
  }

  function setStatus(patch) {
    status = { ...status, ...patch };
    statusListeners.forEach(cb => cb(status));
  }

  // Redraw, unless you're in the middle of dragging or editing a task
  // (a redraw would interrupt you; those re-read storage when they end).
  function redraw() {
    if (!drag && !document.querySelector(".edit-input")) render();
  }

  // ---------- The sync itself ----------
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(syncNow, ms);
  }

  // Only one sync at a time. Asking again while one runs queues one more.
  function syncNow() {
    if (!client || !user || waitingForAnswer) return Promise.resolve();
    if (current) {
      again = true;
      return current;
    }
    current = runSync().finally(() => {
      current = null;
      if (again) {
        again = false;
        schedule(0);
      }
    });
    return current;
  }

  // Every sync remembers the "generation" it started in. Signing out
  // starts a new one, so a sync still waiting on the network when you
  // sign out throws its results away instead of putting the old
  // account's tasks back on this device.
  let generation = 0;
  class Stale extends Error {}
  function stillCurrent(gen) {
    if (gen !== generation) throw new Stale();
  }

  async function runSync() {
    const gen = generation;
    setStatus({ state: "syncing" });
    try {
      syncFromStorage(); // pick up changes another open copy of the app saved
      await push(gen);
      await pull(gen);
      setStatus({ state: "synced", lastSyncedAt: new Date() });
    } catch (err) {
      if (err instanceof Stale) return; // signed out meanwhile: drop it
      console.warn("Sync failed, will retry later:", err);
      setStatus({ state: navigator.onLine ? "error" : "offline" });
    }
  }

  // Upload every task in the outbox. "upsert" = add it, or update it if
  // the database already has it. The database keeps whichever version
  // was changed most recently (see supabase/schema.sql).
  async function push(gen) {
    const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
    const ids = readList(OUTBOX_KEY).filter(id => byId[id]);
    if (ids.length) {
      const sentStamps = Object.fromEntries(ids.map(id => [id, byId[id].updatedAt]));
      const rows = ids.map(id => SyncCore.toRow(byId[id]));
      const { error } = await client.from("tasks").upsert(rows, { onConflict: "user_id,id" });
      if (error) throw error;
      stillCurrent(gen);
      // Uploaded: take them out of the outbox, unless one was edited
      // again while we were uploading.
      const nowById = Object.fromEntries(tasks.map(t => [t.id, t]));
      const left = SyncCore.settleOutbox(ids, readList(OUTBOX_KEY), nowById, sentStamps);
      write(OUTBOX_KEY, left.filter(id => nowById[id])); // and forget ids of tasks that no longer exist
    } else {
      write(OUTBOX_KEY, []); // only ids of tasks that no longer exist were left
    }
  }

  // Download rows changed since the cursor (minus a few minutes of overlap,
  // see pullStart in sync-core.js), oldest first, a page at a time.
  async function pull(gen) {
    let cursor = readText(CURSOR_KEY);
    const start = SyncCore.pullStart(cursor);
    let last = null; // the last row of the previous page
    for (;;) {
      let query = client.from("tasks").select("*")
        .order("synced_at").order("id").limit(PAGE_SIZE);
      if (last) query = query.or(SyncCore.nextPageFilter(last));
      else if (start) query = query.gte("synced_at", start);
      const { data: rows, error } = await query;
      if (error) throw error;
      stillCurrent(gen);
      if (rows.length) {
        const merged = SyncCore.mergePulled(tasks, rows);
        tasks = merged.tasks;
        addToOutbox(merged.requeue); // ours was newer: upload it again
        // Save the tasks BEFORE moving the cursor forward. The other way
        // round, closing the app in between would skip these for good.
        save();
        cursor = SyncCore.latestCursor(rows, cursor);
        write(CURSOR_KEY, cursor);
        last = rows[rows.length - 1];
      }
      if (rows.length < PAGE_SIZE) break;
    }
    tasks = SyncCore.pruneTombstones(tasks, readList(OUTBOX_KEY), Date.now());
    save();
    if (!pulledOnce) {
      pulledOnce = true;
      carryOverUnfinished(); // now safe: we have the latest from other devices
    }
    redraw();
    if (readList(OUTBOX_KEY).length) schedule(0); // upload what got re-queued
  }

  // ---------- Accounts ----------
  // This device's tasks now belong to the signed-in account: queue them
  // all for upload, and download the account's tasks from the start.
  function adopt() {
    const previous = readText(OWNER_KEY);
    if (previous && previous !== user.id) {
      // Leftovers from another account: drop its deleted-task markers.
      tasks = tasks.filter(t => !t.deleted);
      save();
    }
    write(CURSOR_KEY, null);
    write(OUTBOX_KEY, tasks.map(t => t.id));
    write(OWNER_KEY, user.id);
  }

  async function handleAuth(event, session) {
    const nextUser = session?.user ?? null;

    if (event === "SIGNED_OUT" || !nextUser) {
      // Signed out. If you pressed "Sign out", signOut() below already
      // cleared this device. If it happened on its own (session expired,
      // account removed), keep everything: nothing gets lost, and it's
      // uploaded when you sign back in.
      user = null;
      pulledOnce = false;
      waitingForAnswer = false;
      setStatus({ signedIn: false, email: undefined, state: "synced" });
      if (!authKnown) {
        authKnown = true;
        carryOverUnfinished(); // was waiting to see if we'd sync first
        redraw();
      }
      return;
    }

    authKnown = true;
    // SIGNED_IN also fires when you just switch back to the tab: ignore
    // it when it's the same person.
    if (user && user.id === nextUser.id) return;

    user = nextUser;
    setStatus({ signedIn: true, email: user.email });

    const liveTasks = tasks.filter(t => !t.deleted).length;
    const decision = SyncCore.ownership(readText(OWNER_KEY), user.id, liveTasks);
    if (decision === "ask") {
      waitingForAnswer = true;
      ownershipListeners.forEach(cb => cb());
      return;
    }
    if (decision === "adopt") adopt();
    syncNow();
  }

  // Turn Supabase's error into words a person can act on
  function explain(error) {
    if (!navigator.onLine || error.name === "AuthRetryableFetchError") {
      return "You're offline. Connect to the internet and try again.";
    }
    if (error.code === "invalid_credentials") return "Wrong email or password.";
    if (error.code === "email_not_confirmed") {
      return "Check your email and tap the confirmation link, then sign in here.";
    }
    return "Something went wrong: " + error.message;
  }

  async function signIn(email, password) {
    if (!client) return { error: "Sync isn't available right now. Reload the app and try again." };
    const { error } = await client.auth.signInWithPassword({ email, password });
    return error ? { error: explain(error) } : {};
  }

  async function signUp(email, password) {
    if (!client) return { error: "Sync isn't available right now. Reload the app and try again." };
    const { data, error } = await client.auth.signUp({
      email,
      password,
      // where the confirmation email's link should send you back to
      options: { emailRedirectTo: location.origin + location.pathname },
    });
    if (error) return { error: explain(error) };
    return { needsConfirm: !data.session };
  }

  // Signing out on purpose: upload what's left, then clear this device so
  // the next person to sign in here doesn't see your tasks.
  async function signOut({ force = false } = {}) {
    if (!client) return {};
    await syncNow();
    await syncNow(); // again: uploads anything changed during the first one
    if (readList(OUTBOX_KEY).length && !force) return { blocked: true };

    // From here on, no sync may touch this device's tasks.
    generation++;
    clearTimeout(timer);
    again = false;
    user = null;
    await client.auth.signOut({ scope: "local" }); // works offline too
    tasks = [];
    save();
    write(OUTBOX_KEY, null);
    write(CURSOR_KEY, null);
    write(OWNER_KEY, null);
    redraw();
    return {};
  }

  // Answer to "This device has tasks from another account":
  //   "keep"    - add them to the signed-in account
  //   "discard" - remove them from this device
  async function resolveOwnership(choice) {
    if (!user) return;
    if (choice === "discard") {
      tasks = [];
      save();
      redraw();
    }
    adopt();
    waitingForAnswer = false;
    await syncNow();
  }

  // ---------- Start ----------
  // Wait until every script (app.js included) has run before touching the
  // task list.
  document.addEventListener("DOMContentLoaded", () => {
    if (!client) return;
    // Supabase calls this right away with the saved session (if any) and
    // again on every sign-in/out. setTimeout: Supabase advises against
    // doing more Supabase work directly inside this callback.
    client.auth.onAuthStateChange((event, session) => {
      setTimeout(() => handleAuth(event, session), 0);
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) syncNow();
    });
    window.addEventListener("online", () => syncNow());
  });

  return {
    markChanged(ids) {
      addToOutbox(ids);
      if (user) schedule(SYNC_DELAY_MS);
    },
    syncNow,
    signIn,
    signUp,
    signOut,
    resolveOwnership,
    // Carry-over (moving last week's unfinished tasks to today) must wait
    // until we've downloaded other devices' changes, or it could undo them.
    readyForCarryOver() {
      return authKnown && (!user || pulledOnce);
    },
    getStatus() {
      return status;
    },
    onStatus(cb) {
      statusListeners.push(cb);
      cb(status);
    },
    onOwnershipQuestion(cb) {
      ownershipListeners.push(cb);
    },
  };
})();
window.Sync = Sync; // app.js looks for window.Sync

// =============================================================
// Account section in Settings (the markup is in index.html)
// =============================================================
document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("account-form");
  const email = document.getElementById("account-email");
  const password = document.getElementById("account-password");
  const signupBtn = document.getElementById("account-signup");
  const info = document.getElementById("account-info");
  const who = document.getElementById("account-who");
  const statusLine = document.getElementById("account-status");
  const signoutBtn = document.getElementById("account-signout");
  const ask = document.getElementById("account-ask");
  const message = document.getElementById("account-message");
  const buttons = [...document.querySelectorAll(".account button")];

  function say(text, isError = false) {
    message.textContent = text;
    message.classList.toggle("error", isError);
  }

  // Disable the buttons while waiting on the server, so a double tap
  // doesn't send the same request twice.
  async function busy(work) {
    buttons.forEach(b => (b.disabled = true));
    try {
      return await work();
    } finally {
      buttons.forEach(b => (b.disabled = false));
    }
  }

  function statusText(s) {
    if (s.state === "syncing") return "Syncing…";
    if (s.state === "offline") return "Offline — changes will sync later";
    if (s.state === "error") return "Can't reach the server — will retry";
    if (!s.lastSyncedAt) return "";
    const minutes = Math.floor((Date.now() - s.lastSyncedAt) / 60000);
    return minutes < 1 ? "Synced just now" : `Synced ${minutes} min ago`;
  }

  // Signed out: the form. Signed in: who + status, or the question about
  // another account's tasks while that's open.
  function show(s) {
    if (!s.signedIn) ask.hidden = true;
    form.hidden = s.signedIn;
    info.hidden = !s.signedIn || !ask.hidden;
    who.textContent = s.email || "";
    statusLine.textContent = statusText(s);
  }

  Sync.onStatus(show);
  setInterval(() => show(Sync.getStatus()), 30000); // keep "N min ago" fresh

  form.addEventListener("submit", async e => {
    e.preventDefault();
    say("");
    const result = await busy(() => Sync.signIn(email.value.trim(), password.value));
    if (result.error) say(result.error, true);
    else password.value = "";
  });

  signupBtn.addEventListener("click", async () => {
    if (!form.reportValidity()) return; // shows "enter an email" etc.
    say("");
    const result = await busy(() => Sync.signUp(email.value.trim(), password.value));
    if (result.error) say(result.error, true);
    else if (result.needsConfirm) {
      say("Check your email and tap the confirmation link, then sign in here.");
    }
    if (!result.error) password.value = "";
  });

  signoutBtn.addEventListener("click", async () => {
    say("");
    const result = await busy(() => Sync.signOut());
    if (result.blocked) {
      const sure = confirm("Some changes haven't synced yet and will be lost if you sign out now. Sign out anyway?");
      if (sure) await busy(() => Sync.signOut({ force: true }));
    }
  });

  Sync.onOwnershipQuestion(() => {
    ask.hidden = false;
    info.hidden = true;
  });

  async function answer(choice) {
    await busy(() => Sync.resolveOwnership(choice));
    ask.hidden = true;
    show(Sync.getStatus());
  }
  document.getElementById("account-keep").addEventListener("click", () => answer("keep"));
  document.getElementById("account-discard").addEventListener("click", () => answer("discard"));
});
