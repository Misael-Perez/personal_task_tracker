// =============================================================
// Daily Tasks - app logic
//
// Data model: one array of task objects, saved to localStorage
// (a key/value store in the browser that persists on the device).
//
//   { id, text, done, day, createdAt, doneAt }
//
// Every task belongs to one day (`day`, e.g. "2026-12-02"). The page
// shows the list for `selectedDay`, which the widget's arrows change.
// A day with no tasks simply shows an empty list; nothing is deleted
// when you move between days.
// =============================================================

const STORAGE_KEY = "tasks.v1";

// ---------- DOM references ----------
const form = document.getElementById("add-form");
const input = document.getElementById("task-input");
const list = document.getElementById("task-list");
const emptyMsg = document.getElementById("empty");
const counter = document.getElementById("counter");
const dateEl = document.getElementById("date");

// ---------- State ----------
let tasks = load();
let selectedDay = dayKey(); // the day whose list is showing (starts on today)
let justAddedId = null;     // the task to animate on the next render

// ---------- Storage ----------
function load() {
  let raw = null;
  let saved;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    saved = JSON.parse(raw) || [];
  } catch {
    saved = null; // corrupted or unavailable storage
  }
  if (!Array.isArray(saved)) {
    // Unusable data: keep a copy (so it's not lost for good) and start empty.
    // Otherwise the whole app would crash on startup.
    try { if (raw) localStorage.setItem(STORAGE_KEY + ".corrupt", raw); } catch {}
    return [];
  }
  // Drop anything that isn't a proper task (e.g. null or a bare string)
  saved = saved.filter(t => t && typeof t === "object" && t.id != null);
  // Migration: tasks saved before per-day lists existed have no `day`.
  // Back then, unfinished tasks carried over (so they belong on today)
  // and finished ones showed on the day they were finished.
  for (const t of saved) {
    t.id = String(t.id);
    t.text = String(t.text ?? "");
    if (typeof t.day !== "string") t.day = t.done && t.doneAt ? t.doneAt : dayKey();
  }
  // Migration: syncing needs every task to have an order number
  // (`position`), a "last changed" time (`updatedAt`) and a `deleted`
  // flag. Older tasks get them here; their current order is kept.
  saved.forEach((t, i) => SyncCore.migrateTask(t, i, nowIso()));
  return saved;
}

let saveFailedShown = false;
function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
    saveFailedShown = false;
  } catch {
    // Storage full or blocked (e.g. some private-browsing modes): the
    // change is on screen but would be gone after a reload. Say so.
    if (!saveFailedShown) showToast("Couldn't save: your device's storage is full or blocked", 5000);
    saveFailedShown = true;
  }
}

// Re-read the list from storage. Another copy of the app (a second tab,
// or the home-screen app next to a Safari tab) may have changed it since
// we last loaded; acting on our old copy would erase its changes.
function syncFromStorage() {
  try {
    if (localStorage.getItem(STORAGE_KEY) === JSON.stringify(tasks)) return;
  } catch {
    return;
  }
  tasks = load();
  carryOverUnfinished();
}

// Unfinished tasks from before this week can't be reached with the day
// arrows any more, so bring them to today instead of letting them vanish.
// (Finished ones stay where they are, as history.)
function carryOverUnfinished() {
  // Signed in: wait until we've downloaded changes from your other
  // devices (sync.js calls this again then). Otherwise this device's old
  // copy could undo a task you finished elsewhere.
  if (window.Sync && !Sync.readyForCarryOver()) return;
  const weekStart = currentWeek()[0];
  const today = dayKey();
  const moved = [];
  for (const t of tasks) {
    if (!t.done && !t.deleted && t.day < weekStart) {
      t.day = today;
      t.updatedAt = nowIso();
      moved.push(t.id);
    }
  }
  if (moved.length) {
    markChanged(moved);
    save();
  }
}

// ---------- Sync hooks ----------
// The current time in the format the database expects
function nowIso() {
  return new Date().toISOString();
}

// Tell the sync code (sync.js) which tasks changed, so it uploads them.
// When sync.js isn't loaded, or you aren't signed in, this does nothing.
function markChanged(ids) {
  if (ids.length) window.Sync?.markChanged(ids);
}

// ---------- Helpers ----------
// Local date as "YYYY-MM-DD" (avoids UTC issues from toISOString)
function dayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function makeId() {
  // crypto.randomUUID is available in modern Safari; fallback just in case
  return crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random());
}

// "YYYY-MM-DD" -> Date at local midnight (the reverse of dayKey)
function keyToDate(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// The tasks on the day currently being viewed, in rank order
// (Deleted tasks stay in `tasks`, marked `deleted`, until synced; skip them.)
function visibleTasks() {
  return tasks
    .filter(t => t.day === selectedDay && !t.deleted)
    .sort((a, b) => a.position - b.position);
}

// ---------- Ordering helpers ----------
// Ranks only cover the selected day's tasks. These helpers let us reorder
// that day's list and write it back, leaving other days untouched.
function setVisibleOrder(visible) {
  const ids = new Set(visible.map(t => t.id));
  tasks = tasks.filter(t => !ids.has(t.id)).concat(visible);
  // Save the order as numbers too (that's what other devices see)
  markChanged(SyncCore.renumber(visible, nowIso()));
}

// Put a task right after the last unfinished task, i.e. above all the
// finished ones. Its rank = the highest rank among unfinished tasks.
function placeAfterUnfinished(visible, task) {
  let i = 0;
  while (i < visible.length && !visible[i].done) i++;
  visible.splice(i, 0, task);
}

// ---------- Actions ----------
function addTask(text) {
  syncFromStorage();
  const task = {
    id: makeId(),
    text,
    done: false,
    day: selectedDay, // added to whichever day you're looking at
    createdAt: dayKey(),
    doneAt: null,
    updatedAt: nowIso(),
    deleted: false,
    // position: set by setVisibleOrder below
  };
  const visible = visibleTasks();
  placeAfterUnfinished(visible, task); // new task = highest unfinished rank
  setVisibleOrder(visible);
  justAddedId = task.id;
  save();
  render();
}

function toggleTask(id) {
  syncFromStorage();
  const visible = visibleTasks();
  const index = visible.findIndex(t => t.id === id);
  if (index === -1) return;
  const [task] = visible.splice(index, 1); // take it out of its spot

  task.done = !task.done;
  task.doneAt = task.done ? dayKey() : null;
  task.updatedAt = nowIso();

  if (task.done) visible.push(task);          // done -> bottom, highest rank
  else placeAfterUnfinished(visible, task);   // undone -> highest unfinished rank

  setVisibleOrder(visible);
  markChanged([task.id]); // even if its position didn't change
  save();
  renderAnimated();
}

function deleteTask(id) {
  syncFromStorage();
  // Mark it deleted instead of removing it, so your other devices find
  // out it was deleted when they sync. It's hidden everywhere from now.
  const task = tasks.find(t => t.id === id);
  if (task) {
    task.deleted = true;
    task.updatedAt = nowIso();
    markChanged([id]);
  }
  save();
  render();
}

function editTask(id, text) {
  syncFromStorage();
  const task = tasks.find(t => t.id === id && !t.deleted);
  if (task) {
    task.text = text;
    task.updatedAt = nowIso();
    markChanged([id]);
  }
  save();
  render();
}

// ---------- Inline editing ----------
// Double-click a task's text to edit it in place:
//   Enter or clicking away -> save
//   Escape                 -> cancel
//   Emptied text           -> cancel (keeps the old text; use ✕ to delete)
function startEdit(li) {
  const span = li.querySelector(".task-text");
  if (!span || drag) return;
  const id = li.dataset.id;
  const original = span.textContent;

  const field = document.createElement("input");
  field.type = "text";
  field.className = "edit-input";
  field.value = original;
  field.maxLength = 200;
  field.setAttribute("aria-label", "Edit task");
  span.replaceWith(field);
  field.focus();
  field.select(); // select all so you can retype or tweak

  // Enter triggers finish() and then render() removes the field, which also
  // fires "blur" -> finish() again. The flag makes sure we only act once.
  let finished = false;
  function finish(saveIt) {
    if (finished) return;
    finished = true;
    const text = field.value.trim();
    if (saveIt && text && text !== original) editTask(id, text);
    else render(); // put the original text back
  }

  field.addEventListener("keydown", e => {
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  });
  field.addEventListener("blur", () => finish(true));
}

// ---------- Rendering ----------
function render() {
  // Tasks are shown in the order they're stored, and that order IS the
  // ranking. A task's rank is just its position + 1, so it never has to
  // be stored or updated by hand:
  //   - new task       -> placed after the last unfinished task
  //   - checked done   -> moved to the bottom (highest rank)
  //   - unchecked      -> placed after the last unfinished task
  //   - deleted        -> removed, so everything after it moves up 1
  //   - dragged        -> removed and re-inserted at the drop spot
  const items = visibleTasks();

  list.innerHTML = "";
  items.forEach((task, index) => {
    const li = document.createElement("li");
    li.className = "task" + (task.done ? " done" : "");
    li.dataset.id = task.id;

    const rank = document.createElement("span");
    rank.className = "rank";
    rank.textContent = index + 1;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = task.done;
    checkbox.setAttribute("aria-label", "Mark done");

    // textContent (not innerHTML) so task text can never inject HTML
    const span = document.createElement("span");
    span.className = "task-text";
    span.textContent = task.text;
    span.title = "Double-click to edit";

    const del = document.createElement("button");
    del.className = "delete-btn";
    del.textContent = "✕";
    del.setAttribute("aria-label", "Delete task");

    li.append(rank, checkbox, span, del);
    list.appendChild(li);
  });

  const doneCount = items.filter(t => t.done).length;
  emptyMsg.hidden = items.length > 0;
  counter.textContent = items.length ? `${doneCount} of ${items.length} done` : "";

  if (justAddedId) {
    animateDrop(rowById(justAddedId));
    justAddedId = null;
  }

  renderDay(); // titles, arrows and week-strip dots depend on the tasks too
}

// ---------- Animation ----------
// render(), but every row that changed position slides to its new spot
// instead of jumping (FLIP: First, Last, Invert, Play).
function renderAnimated() {
  // First: remember where every row is now
  const before = new Map();
  for (const li of list.children) before.set(li.dataset.id, li.getBoundingClientRect().top);

  render(); // Last: rows are now in their new positions

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const li of list.children) {
    const oldTop = before.get(li.dataset.id);
    if (oldTop === undefined) continue;
    const dy = oldTop - li.getBoundingClientRect().top; // Invert
    if (!dy) continue;
    li.animate(                                          // Play
      [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
      { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
  }
}

// Makes a new task look like it drops out of the input box and slides
// down into its place in the list.
//
// Technique: the element is already in its final spot. We measure how
// far it is below the input, start it shifted up by that distance
// (translateY), and animate the shift back to 0. Animating `transform`
// and `opacity` is cheap: the GPU moves pixels without re-laying out
// the page, so it stays smooth on a phone.
function animateDrop(li) {
  if (!li) return;
  // Respect the iPhone's "Reduce Motion" accessibility setting
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const distance = input.getBoundingClientRect().top - li.getBoundingClientRect().top;

  // Draw it above the other rows while it slides over them
  li.classList.add("dropping");

  const lift = "0 8px 24px rgba(0, 0, 0, 0.18)"; // shadow = "floating" look
  const anim = li.animate(
    [
      { transform: `translateY(${distance}px) scale(0.96)`, opacity: 0, boxShadow: lift },
      { opacity: 1, offset: 0.12 },                     // fade in quickly
      { boxShadow: lift, offset: 0.7 },
      { transform: "translateY(0) scale(1)", opacity: 1, boxShadow: "0 0 0 rgba(0,0,0,0)" },
    ],
    { duration: 500, easing: "cubic-bezier(0.22, 1, 0.36, 1)" } // fast start, soft landing
  );
  anim.onfinish = anim.oncancel = () => li.classList.remove("dropping");
}

// =============================================================
// Day navigation (the widget's arrows)
// =============================================================

// Which day the week starts on: 0 = Sunday, 1 = Monday.
const WEEK_STARTS_ON = 1;

const dayTitle = document.getElementById("day-title");
const prevBtn = document.getElementById("prev-day");
const nextBtn = document.getElementById("next-day");
const weekStrip = document.getElementById("week-strip");

// The 7 day keys of the current week, e.g. ["2026-11-29", ..., "2026-12-05"]
function currentWeek() {
  const today = keyToDate(dayKey());
  const offset = (today.getDay() - WEEK_STARTS_ON + 7) % 7; // days since week start
  const days = [];
  for (let i = 0; i < 7; i++) {
    // new Date(y, m, d) handles month/year rollover (e.g. Dec 32 -> Jan 1)
    days.push(dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset + i)));
  }
  return days;
}

// Move the view by `delta` days (-1 = previous, +1 = next), within this week only.
function changeDay(delta) {
  if (drag) return;
  const week = currentWeek();
  const target = week.indexOf(selectedDay) + delta;
  if (target < 0 || target >= week.length) return; // edge of the week
  goToDay(week[target], delta);
}

function goToDay(key, direction = 0) {
  if (key === selectedDay) return;
  selectedDay = key;
  render(); // also calls renderDay()
  // Slide the list in from the side you're moving toward
  if (direction && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    list.animate(
      [{ opacity: 0, transform: `translateX(${Math.sign(direction) * 24}px)` }, { opacity: 1, transform: "none" }],
      { duration: 220, easing: "ease-out" }
    );
  }
}

// Update everything that depends on the selected day: the page title,
// the widget's day/date, the arrow buttons and the week strip.
function renderDay() {
  const today = dayKey();
  const date = keyToDate(selectedDay);
  const diff = Math.round((date - keyToDate(today)) / 86400000); // days from today

  const weekday = date.toLocaleDateString(undefined, { weekday: "long" });
  dayTitle.textContent =
    diff === 0 ? "Today" : diff === -1 ? "Yesterday" : diff === 1 ? "Tomorrow" : weekday;

  dateEl.textContent = date.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
  clockDay.textContent = weekday;
  clockDate.textContent = date.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });

  const week = currentWeek();
  const i = week.indexOf(selectedDay);
  prevBtn.disabled = i <= 0;
  nextBtn.disabled = i >= week.length - 1;

  // Week strip: one button per day. Highlight the selected day, outline
  // today, and put a dot under days that have tasks.
  weekStrip.innerHTML = "";
  for (const key of week) {
    const d = keyToDate(key);
    const btn = document.createElement("button");
    btn.className = "week-day";
    btn.classList.toggle("selected", key === selectedDay);
    btn.classList.toggle("today", key === today);
    btn.classList.toggle("has-tasks", tasks.some(t => t.day === key && !t.deleted));
    btn.dataset.day = key;
    btn.setAttribute("aria-label", d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }));

    const letter = document.createElement("span");
    letter.className = "week-letter";
    letter.textContent = d.toLocaleDateString(undefined, { weekday: "narrow" }); // "M", "T"...
    const num = document.createElement("span");
    num.className = "week-num";
    num.textContent = d.getDate();

    btn.append(letter, num);
    weekStrip.appendChild(btn);
  }

  renderWeather(); // show the selected day's weather
}

prevBtn.addEventListener("click", () => changeDay(-1));
nextBtn.addEventListener("click", () => changeDay(1));

weekStrip.addEventListener("click", e => {
  const btn = e.target.closest(".week-day");
  if (!btn || drag) return;
  const week = currentWeek();
  goToDay(btn.dataset.day, week.indexOf(btn.dataset.day) - week.indexOf(selectedDay));
});

// Keyboard: ← / → switch days (unless you're typing in the task box)
document.addEventListener("keydown", e => {
  // Only skip when typing in a text box (not e.g. a focused checkbox),
  // or when using the Settings panel
  if (e.target.matches?.('input[type="text"], textarea')) return;
  if (e.target.closest?.(".settings-panel")) return;
  if (e.key === "ArrowLeft") changeDay(-1);
  if (e.key === "ArrowRight") changeDay(1);
});

// ---------- Events ----------
form.addEventListener("submit", async e => {
  e.preventDefault(); // stop the browser from reloading the page
  const text = input.value.trim();
  if (!text) return;

  // Easter egg: a secret phrase unlocks a character instead of becoming
  // a task (see "Secret characters" in the Settings section)
  const secretId = await secretCharacterFor(text);
  if (secretId) {
    const ch = CHARACTERS[secretId];
    input.value = "";
    if (isUnlocked(secretId)) {
      showToast(`${ch.emoji} ${ch.name} is already unlocked (Settings → Walking character)`, 3500);
    } else {
      unlock(secretId);
      updateSetting("character", secretId); // switch to them right away
      showToast(`🎉 Secret unlocked! Meet ${ch.emoji} ${ch.name}`, 3500);
    }
    return;
  }

  addTask(text);
  input.value = "";
  input.focus();
});

// Event delegation: one listener on the list handles every task's
// checkbox and delete button, instead of one listener per element.
list.addEventListener("click", e => {
  const li = e.target.closest(".task");
  if (!li) return;
  const id = li.dataset.id;

  if (e.target.matches('input[type="checkbox"]')) toggleTask(id);
  else if (e.target.matches(".delete-btn")) deleteTask(id);
});

// Double-click a task's text to edit it
list.addEventListener("dblclick", e => {
  if (e.target.matches(".task-text")) startEdit(e.target.closest(".task"));
});

// Coming back to the app (e.g. the next morning): check for a new day.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkForNewDay();
});

// =============================================================
// Drag to reorder
//
// Mouse: press on a task and move it.
// Touch: press and HOLD a task for a moment, then move it. (A plain
//        swipe still scrolls the page, so dragging doesn't fight scrolling.)
//
// While dragging:
//   - the grabbed task follows the pointer
//   - the other tasks slide up/down to open a gap where it will land
//   - the rank numbers update live to preview the new ranks
// On release, the task is moved in the `tasks` array, which changes the
// ranks (rank = position + 1, see render()).
//
// Everything visual uses `transform`, so nothing is re-laid out mid-drag.
// =============================================================

const HOLD_MS = 300;      // touch: how long to hold before a drag starts
const MOUSE_SLOP = 5;     // mouse: px of movement before a press becomes a drag
const TOUCH_SLOP = 8;     // touch: moving more than this during the hold = scrolling

let pending = null; // a press that might turn into a drag
let drag = null;    // the drag in progress

// --- Shared drag logic (used by both mouse and touch) ---

function beginDrag(li, startY) {
  // The list may have been redrawn since the press (e.g. pressing a row
  // while editing another one saves the edit, which redraws). Then `li` is
  // an old row no longer on the page: use the same task's current row.
  if (!li.isConnected) li = rowById(li.dataset.id);
  if (!li) return;
  const items = [...list.children];
  // If a row is still mid-animation (e.g. a task you just added), jump it
  // to its final spot first so the positions we measure are real.
  items.forEach(el => el.getAnimations().forEach(a => a.finish()));
  drag = {
    li,
    items,
    startY,
    startIndex: items.indexOf(li),
    newIndex: items.indexOf(li),
    height: li.offsetHeight,
    // where every row's middle was before anything moved
    mids: items.map(el => {
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2;
    }),
  };
  li.classList.add("dragging");
  list.classList.add("reordering");
}

function moveDrag(y) {
  const { li, items, startIndex, height, mids, startY } = drag;
  const dy = y - startY;
  li.style.transform = `translateY(${dy}px) scale(1.02)`;

  // Where would it land? = how many OTHER rows' midpoints are above
  // the dragged row's midpoint.
  const center = mids[startIndex] + dy;
  let newIndex = 0;
  items.forEach((el, i) => {
    if (i !== startIndex && mids[i] < center) newIndex++;
  });
  drag.newIndex = newIndex;

  // Shift the rows in between to open a gap, and preview new ranks.
  items.forEach((el, i) => {
    if (i === startIndex) return;
    let shift = 0;
    if (startIndex < newIndex && i > startIndex && i <= newIndex) shift = -height; // move up
    if (startIndex > newIndex && i < startIndex && i >= newIndex) shift = height;  // move down
    el.style.transform = shift ? `translateY(${shift}px)` : "";
    el.querySelector(".rank").textContent = i + 1 + Math.sign(shift);
  });
  li.querySelector(".rank").textContent = newIndex + 1;
}

function endDrag() {
  const { li, startIndex, newIndex } = drag;
  const droppedTop = li.getBoundingClientRect().top; // where it was let go
  const id = li.dataset.id;
  drag = null;
  list.classList.remove("reordering");

  if (newIndex !== startIndex) moveTask(id, newIndex);
  render(); // redraw everything in the new order (clears all transforms)

  // Smooth landing (FLIP again): start the row where it was dropped and
  // glide it into its real slot.
  const landed = rowById(id);
  if (!landed) return;
  const dy = droppedTop - landed.getBoundingClientRect().top;
  if (dy) {
    landed.animate(
      [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
      { duration: 180, easing: "ease-out" }
    );
  }
}

// Move a task from one rank position to another in the data.
// Only today's visible tasks are ranked, so we reorder that subset and
// keep any hidden (finished on earlier days) tasks as they are.
function moveTask(id, to) {
  syncFromStorage();
  const visible = visibleTasks();
  const from = visible.findIndex(t => t.id === id);
  if (from === -1) return; // deleted in another copy of the app meanwhile
  const [moved] = visible.splice(from, 1); // take it out...
  visible.splice(to, 0, moved);            // ...and insert it at the new spot
  setVisibleOrder(visible);
  save();
}

// The row currently on the page for a task id (CSS.escape: ids come from
// storage, so don't let an odd character break the selector)
function rowById(id) {
  return list.querySelector(`[data-id="${CSS.escape(id)}"]`);
}

// A press on the checkbox or delete button is a tap, not a drag.
function draggableRow(target) {
  if (target.closest("input, button")) return null;
  return target.closest(".task");
}

// --- Mouse (and pen/trackpad) input: Pointer Events ---

list.addEventListener("pointerdown", e => {
  if (e.pointerType === "touch" || e.button !== 0) return; // touch handled below
  const li = draggableRow(e.target);
  if (!li) return;
  pending = { li, x: e.clientX, y: e.clientY };
});

window.addEventListener("pointermove", e => {
  if (e.pointerType === "touch") return;
  if (pending && !drag) {
    if (Math.hypot(e.clientX - pending.x, e.clientY - pending.y) > MOUSE_SLOP) {
      beginDrag(pending.li, pending.y);
      pending = null;
    }
  }
  if (drag) moveDrag(e.clientY);
});

window.addEventListener("pointerup", e => {
  if (e.pointerType === "touch") return;
  pending = null;
  if (drag) endDrag();
});

// --- Touch input (iPhone): Touch Events, press-and-hold to start ---

list.addEventListener("touchstart", e => {
  const li = draggableRow(e.target);
  if (!li || e.touches.length > 1) return;
  const t = e.touches[0];
  pending = {
    li,
    x: t.clientX,
    y: t.clientY,
    timer: setTimeout(() => {
      const y = pending.y;
      pending = null;
      beginDrag(li, y);
    }, HOLD_MS),
  };
}, { passive: true });

// passive: false is required so preventDefault() can stop the page
// from scrolling while a task is being dragged.
document.addEventListener("touchmove", e => {
  const t = e.touches[0];
  // A swipe on the Settings panel should never scroll the tasks behind it.
  // When the panel is taller than the screen it scrolls itself (and CSS
  // overscroll-behavior keeps it there); when it all fits, there's nothing
  // to scroll, so swallow the swipe instead of passing it to the page.
  const panel = e.target.closest?.(".settings-panel");
  if (panel) {
    if (panel.scrollHeight <= panel.clientHeight) e.preventDefault();
    return;
  }
  if (drag) {
    e.preventDefault();
    moveDrag(t.clientY);
  } else if (pending && Math.hypot(t.clientX - pending.x, t.clientY - pending.y) > TOUCH_SLOP) {
    clearTimeout(pending.timer); // finger moved before the hold: it's a scroll
    pending = null;
  }
}, { passive: false });

function touchEnd() {
  if (pending) clearTimeout(pending.timer);
  pending = null;
  if (drag) endDrag();
}
document.addEventListener("touchend", touchEnd);
document.addEventListener("touchcancel", touchEnd);

// =============================================================
// Clock widget
// The time is the live system clock (new Date()). The day and date
// above/below it show the SELECTED day (see renderDay). Formatting follows
// the computer's own settings (12h vs 24h, language) because we pass
// `undefined` as the locale.
// =============================================================
const clockDay = document.getElementById("clock-day");
const clockTime = document.getElementById("clock-time");
const clockDate = document.getElementById("clock-date");

let lastToday = dayKey();

// Midnight passed (app left open, or reopened the next day).
function checkForNewDay() {
  const today = dayKey();
  if (today === lastToday || drag) return;
  // If you were looking at "today", follow it to the new today.
  // If the week rolled over, the old day is no longer reachable: go to today.
  if (selectedDay === lastToday || !currentWeek().includes(selectedDay)) {
    selectedDay = today;
  }
  lastToday = today;
  carryOverUnfinished(); // a new week: bring last week's unfinished tasks along
  render();
}

function updateClock() {
  const now = new Date();
  checkForNewDay();

  clockTime.textContent = now.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

  // Schedule the next update exactly at the start of the next minute,
  // so the display changes the moment the minute does.
  // (A plain setInterval(…, 60000) would be up to a minute late and drift.)
  const msIntoMinute = now.getSeconds() * 1000 + now.getMilliseconds();
  setTimeout(updateClock, 60000 - msIntoMinute);
}

updateClock();

// =============================================================
// Weather (inside the calendar widget)
//
// Data: Open-Meteo (https://open-meteo.com), free with no API key, so
// it's safe to call straight from the browser on a static site.
// Location: the browser's geolocation (asks permission once). The
// coordinates are rounded to ~1 km before being sent.
//
// One request gets this whole week: current conditions plus a daily
// forecast from 6 days ago to 6 days ahead. The result is saved to
// localStorage, so the widget still shows the last weather offline.
// =============================================================

const WEATHER_KEY = "weather.v1";
const WEATHER_MAX_AGE = 30 * 60 * 1000; // refetch after 30 minutes
const WINDY_NOW_MPH = 20;               // current wind at/above this = "Windy"
const WINDY_DAY_MPH = 25;               // a day's max wind at/above this = "Windy"

const weatherIcon = document.getElementById("weather-icon");
const weatherTemp = document.getElementById("weather-temp");
const weatherCond = document.getElementById("weather-cond");
const weatherRange = document.getElementById("weather-range");
const weatherUpdated = document.getElementById("weather-updated");

const weatherHelp = document.getElementById("weather-help");
const weatherSteps = document.getElementById("weather-steps");
const weatherRetry = document.getElementById("weather-retry");

let weather = loadWeather(); // { fetchedAt, data } or null
// null | "denied" (you blocked location for this site)
//      | "unavailable" (the device's location service is off / no fix)
//      | "failed" (couldn't reach the weather service)
let weatherError = null;
let weatherLoading = false;

function loadWeather() {
  try {
    return JSON.parse(localStorage.getItem(WEATHER_KEY));
  } catch {
    return null;
  }
}

// geolocation uses callbacks; wrap it in a Promise so we can `await` it
function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject({ code: 2 });
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      timeout: 15000,
      maximumAge: WEATHER_MAX_AGE, // a recent cached position is fine
    });
  });
}

async function refreshWeather(force = false) {
  const fresh = weather && Date.now() - weather.fetchedAt < WEATHER_MAX_AGE;
  if ((fresh && !force) || weatherLoading) return renderWeather();

  weatherLoading = true;
  renderWeather();
  try {
    const pos = await getPosition();
    const params = new URLSearchParams({
      latitude: pos.coords.latitude.toFixed(2),   // ~1 km precision
      longitude: pos.coords.longitude.toFixed(2),
      current: "temperature_2m,weather_code,wind_speed_10m,is_day",
      daily: "weather_code,temperature_2m_max,temperature_2m_min,wind_speed_10m_max",
      temperature_unit: "fahrenheit",
      wind_speed_unit: "mph",
      timezone: "auto", // daily dates in your local time zone
      past_days: 6,     // so earlier days of this week have data too
      forecast_days: 7,
    });
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    weather = { fetchedAt: Date.now(), data: await res.json() };
    localStorage.setItem(WEATHER_KEY, JSON.stringify(weather));
    weatherError = null;
  } catch (err) {
    // Geolocation errors have a numeric code:
    //   1 = permission denied, 2 = position unavailable, 3 = timeout
    if (err && err.code === 1) weatherError = "denied";
    else if (err && (err.code === 2 || err.code === 3)) weatherError = "unavailable";
    else weatherError = "failed";
  }
  weatherLoading = false;
  renderWeather();
}

// Turn a WMO weather code (what Open-Meteo returns) into a label + icon.
// Calm, clear/cloudy weather with strong wind is shown as "Windy".
function describeWeather(code, windMph, windyAt, isDay) {
  const calm = code <= 3;
  if (calm && windMph >= windyAt) return { label: "Windy", icon: "wind" };
  if (code === 0) return isDay ? { label: "Sunny", icon: "sun" } : { label: "Clear", icon: "moon" };
  if (code <= 2) return { label: "Partly cloudy", icon: isDay ? "partly" : "cloud" };
  if (code === 3) return { label: "Cloudy", icon: "cloud" };
  if (code <= 48) return { label: "Foggy", icon: "fog" };
  if (code <= 57) return { label: "Drizzle", icon: "rain" };
  if (code <= 67) return { label: "Rainy", icon: "rain" };
  if (code <= 77) return { label: "Snowy", icon: "snow" };
  if (code <= 82) return { label: "Showers", icon: "rain" };
  if (code <= 86) return { label: "Snow showers", icon: "snow" };
  return { label: "Thunderstorms", icon: "storm" };
}

// Weather icons, drawn as inline SVG (no image files to load or cache)
const CLOUD = '<path d="M19 46h27a10 10 0 0 0 1.5-19.9A14 14 0 0 0 21 24.5 11 11 0 0 0 19 46z" fill="#AEB6C2"/>';
const WEATHER_ICONS = {
  sun:
    '<circle cx="32" cy="32" r="11" fill="#FFB300"/>' +
    '<g stroke="#FFB300" stroke-width="4" stroke-linecap="round">' +
    '<path d="M32 8v6M32 50v6M8 32h6M50 32h6M15 15l4.2 4.2M44.8 44.8 49 49M15 49l4.2-4.2M44.8 19.2 49 15"/></g>',
  moon: '<path d="M40 10a22 22 0 1 0 14 34A18 18 0 0 1 40 10z" fill="#FFD54F"/>',
  partly:
    '<circle cx="24" cy="22" r="9" fill="#FFB300"/>' +
    '<g stroke="#FFB300" stroke-width="3.5" stroke-linecap="round"><path d="M24 5v4M7 22h4M12 10l2.8 2.8M36 10l-2.8 2.8"/></g>' +
    CLOUD,
  cloud: CLOUD,
  rain: CLOUD + '<g stroke="#4FA3FF" stroke-width="4" stroke-linecap="round"><path d="M24 51l-3 7M34 51l-3 7M44 51l-3 7"/></g>',
  snow: CLOUD + '<g fill="#9CCBFF"><circle cx="23" cy="54" r="3"/><circle cx="33" cy="57" r="3"/><circle cx="43" cy="54" r="3"/></g>',
  storm: CLOUD + '<path d="M34 46l-8 11h7l-3 9 10-13h-7l3-7z" fill="#FFB300"/>',
  fog:
    '<g stroke="#AEB6C2" stroke-width="4" stroke-linecap="round">' +
    '<path d="M12 24h40M8 34h44M14 44h36"/></g>',
  wind:
    '<g fill="none" stroke="#8FA3B8" stroke-width="4" stroke-linecap="round">' +
    '<path d="M8 26h30a7 7 0 1 0-7-7"/><path d="M8 36h40a7 7 0 1 1-7 7"/><path d="M8 46h18"/></g>',
};

function renderWeather() {
  const setText = (temp, cond, range, updated) => {
    weatherTemp.textContent = temp;
    weatherCond.textContent = cond;
    weatherRange.textContent = range;
    weatherUpdated.textContent = updated;
  };

  // Location problem: show steps for turning it on (even over old saved
  // weather, since that would otherwise silently go stale)
  const locationProblem = !weatherLoading && (weatherError === "denied" || weatherError === "unavailable");
  weatherHelp.hidden = !locationProblem;
  if (locationProblem) {
    renderLocationSteps(weatherError);
    weatherIcon.innerHTML = "";
    return setText(
      "",
      weatherError === "denied" ? "Location is off" : "Can't find your location",
      "Turn on location to see the weather:",
      ""
    );
  }

  // Nothing saved yet: show a status message instead
  if (!weather) {
    weatherIcon.innerHTML = "";
    if (weatherLoading) return setText("", "Loading weather…", "", "");
    if (weatherError === "failed") return setText("", "Weather unavailable", "Couldn't reach the weather service.", "");
    return setText("", "", "", "");
  }

  const { current, daily } = weather.data;
  const i = daily.time.indexOf(selectedDay);
  const isToday = selectedDay === dayKey();

  if (i === -1 && !isToday) {
    weatherIcon.innerHTML = "";
    return setText("", "No forecast for this day", "", updatedText());
  }

  // Today: the current conditions. Other days: that day's forecast.
  const temp = isToday ? current.temperature_2m : daily.temperature_2m_max[i];
  const info = isToday
    ? describeWeather(current.weather_code, current.wind_speed_10m, WINDY_NOW_MPH, current.is_day)
    : describeWeather(daily.weather_code[i], daily.wind_speed_10m_max[i], WINDY_DAY_MPH, true);

  weatherIcon.innerHTML = `<svg viewBox="0 0 64 64" width="56" height="56">${WEATHER_ICONS[info.icon]}</svg>`;
  setText(
    `${Math.round(temp)}°`,
    info.label,
    i === -1 ? "" : `H ${Math.round(daily.temperature_2m_max[i])}°  ·  L ${Math.round(daily.temperature_2m_min[i])}°`,
    updatedText()
  );
}

// "Updated 6:12 PM" (adds the date if it wasn't today), plus a note if
// the last refresh failed and we're showing older saved data.
function updatedText() {
  const at = new Date(weather.fetchedAt);
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const when = dayKey(at) === dayKey() ? time : `${at.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
  const note = weatherLoading ? " · refreshing…" : weatherError === "failed" ? " · offline" : "";
  return `Updated ${when}${note}`;
}

// ---------- "Location is off" help ----------
// A web page can't open the phone's or computer's Settings app for you,
// so instead we detect the device/browser and show the exact steps.
function deviceInfo() {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac, but Macs don't have touch screens
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const mac = !ios && /Macintosh/.test(ua);
  const windows = /Windows/.test(ua);
  // Order matters: Samsung Internet and Edge also say "Chrome" in their
  // user agent, and Chrome also says "Safari".
  const browser = /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /Edg(A)?\//.test(ua) ? "Edge"
    : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : "your browser";
  return { ios, android, mac, windows, browser };
}

// Returns a list of steps (HTML strings we wrote ourselves, safe to insert)
function locationSteps(kind) {
  const { ios, android, mac, windows, browser } = deviceInfo();

  if (android) {
    // The browser's menu path works both in a browser tab and in the
    // installed home-screen app (which has no address bar).
    const siteStep =
      browser === "Samsung Internet"
        ? "Open <b>Samsung Internet</b>, tap <b>☰ → Settings → Sites and downloads → Site permissions → Location</b>, and allow this site"
        : browser === "Firefox"
        ? "Open <b>Firefox</b>, tap <b>⋮ → Settings → Site permissions → Location</b>, and allow this site"
        : `Open <b>${browser === "your browser" ? "Chrome" : browser}</b>, tap <b>⋮ → Settings → Site settings → Location</b>, and allow this site`;
    const phoneStep = `In your phone's <b>Settings → Location</b>, turn <b>Use location</b> on`;
    const appStep = `In <b>Settings → Apps → ${browser === "your browser" ? "your browser" : browser} → Permissions → Location</b>, choose <b>Allow only while using the app</b>`;
    const steps = kind === "unavailable" ? [phoneStep, appStep, siteStep] : [siteStep, phoneStep, appStep];
    return [...steps, "Come back here and tap <b>Try again</b>"];
  }

  if (ios) {
    return [
      "Open the <b>Settings</b> app",
      "Go to <b>Privacy &amp; Security → Location Services</b> and make sure it's <b>on</b>",
      "Scroll down to <b>Safari Websites</b> and choose <b>While Using the App</b>",
      "Come back here and tap <b>Try again</b>",
    ];
  }

  // Step for the computer's own location switch (needed when kind is
  // "unavailable", and a common cause of "denied" too)
  const systemStep = mac
    ? `Also check <b>System Settings → Privacy &amp; Security → Location Services</b>: it should be on, and on for <b>${browser}</b>`
    : windows
    ? "Also check <b>Settings → Privacy &amp; security → Location</b>: location services should be on"
    : "Make sure your device's location services are on";

  const siteSteps =
    browser === "Safari"
      ? ["In the menu bar choose <b>Safari → Settings → Websites → Location</b>", "Set this website to <b>Allow</b>"]
      : browser === "Firefox"
      ? ["Click the <b>icon to the left of the address bar</b>", "Remove the <b>blocked location</b> permission"]
      : ["Click the <b>icon to the left of the address bar</b> (sliders or lock)", "Turn <b>Location</b> on (Allow)"];

  // Device location off: lead with the system step
  const steps = kind === "unavailable" ? [systemStep.replace(/^Also check/, "Open"), ...siteSteps] : [...siteSteps, systemStep];
  return [...steps, "Then click <b>Try again</b>"];
}

function renderLocationSteps(kind) {
  weatherSteps.innerHTML = locationSteps(kind).map(s => `<li>${s}</li>`).join("");
}

weatherRetry.addEventListener("click", () => refreshWeather(true));

// If the browser can tell us when the location permission changes (e.g.
// you just allowed it in the address bar), retry automatically.
if (navigator.permissions) {
  navigator.permissions
    .query({ name: "geolocation" })
    .then(status => {
      status.onchange = () => {
        if (status.state !== "denied") refreshWeather(true);
      };
    })
    .catch(() => {}); // not supported in this browser: the button still works
}

// Refresh on start, when you come back to the app, and every 10 minutes
// (refreshWeather skips the network if the saved data is under 30 min old).
refreshWeather();
setInterval(refreshWeather, 10 * 60 * 1000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshWeather();
});

// =============================================================
// Settings (gear icon, top right)
//
// Each setting maps to CSS variables on <html> (see the top of
// style.css). We save both the choices ("settings.v1") and the exact
// variables they produce ("settings.vars"); a tiny script in index.html's
// <head> applies the variables before the page is drawn, so there's no
// flash of the default look on startup.
// =============================================================

const SETTINGS_KEY = "settings.v1";
const SETTINGS_VARS_KEY = "settings.vars";

// null = follow the light/dark theme
const BACKGROUNDS = [
  { name: "Default", value: null },
  { name: "Sky", value: "#dbeafe" },
  { name: "Mint", value: "#d1fae5" },
  { name: "Peach", value: "#ffe4d6" },
  { name: "Lavender", value: "#e9e3ff" },
  { name: "Sand", value: "#f1e7d4" },
  { name: "Slate", value: "#334155" },
  { name: "Forest", value: "#173d30" },
  { name: "Midnight", value: "#0f172a" },
];

// Font "stacks": the first font the device has is used. These are all
// built into the operating systems, so nothing is downloaded and every
// font works offline.
const FONTS = {
  system: { name: "System", stack: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' },
  rounded: { name: "Rounded", stack: 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif' },
  serif: { name: "Serif", stack: 'ui-serif, "New York", Georgia, "Times New Roman", serif' },
  modern: { name: "Modern", stack: '"Avenir Next", Avenir, "Century Gothic", "Helvetica Neue", Arial, sans-serif' },
  mono: { name: "Mono", stack: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace' },
};

// Multipliers for every font size in style.css (calc(Npx * var(--fs)))
const SIZES = {
  small: { name: "S", label: "Small", scale: 0.9 },
  default: { name: "M", label: "Default", scale: 1 },
  large: { name: "L", label: "Large", scale: 1.12 },
  xlarge: { name: "XL", label: "Extra large", scale: 1.25 },
};

// Text color groups: every piece of text in the app uses one of these
// four CSS variables, so each group changes all text of that color.
const COLOR_GROUPS = [
  { key: "textColor", cssVar: "--text", name: "Main text", desc: "Tasks, titles, time, temperature" },
  { key: "mutedColor", cssVar: "--muted", name: "Secondary text", desc: "Dates, ranks, labels, “Updated”" },
  { key: "accentColor", cssVar: "--accent", name: "Accent", desc: "Weekday, arrows, today, buttons" },
  { key: "onAccentColor", cssVar: "--on-accent", name: "Button text", desc: "Text on blue buttons: +, ✓, Try again" },
];

const DEFAULT_SETTINGS = {
  bg: null,
  font: "system",
  size: "default",
  // null = use the theme's own color
  textColor: null,
  mutedColor: null,
  accentColor: null,
  onAccentColor: null,
  // walking character in the header: a key of CHARACTERS (characters.js), or "off"
  character: DEFAULT_CHARACTER,
};

// =============================================================
// Secret characters (easter eggs)
//
// A character with a `secret` (see characters.js) is locked until its
// phrase is typed into the "Add a task…" box. The phrase itself is never
// in the code (the repo is public), only its SHA-256 hash: a fingerprint
// that can't be turned back into the phrase. We hash what you type and
// look for a character with the same fingerprint.
// =============================================================
const UNLOCKS_KEY = "unlocks.v1"; // kept apart from settings: Reset doesn't re-lock

function isUnlocked(id) {
  try {
    return (JSON.parse(localStorage.getItem(UNLOCKS_KEY)) || []).includes(id);
  } catch {
    return false;
  }
}

function unlock(id) {
  try {
    const list = JSON.parse(localStorage.getItem(UNLOCKS_KEY)) || [];
    if (!list.includes(id)) localStorage.setItem(UNLOCKS_KEY, JSON.stringify([...list, id]));
  } catch {}
}

function isAvailable(id) {
  const ch = CHARACTERS[id];
  return !!ch && (!ch.secret || isUnlocked(id));
}

// The character to actually show: "off", or an available character.
// Unknown or still-locked choices fall back to the default one.
function activeCharacter(s) {
  if (s.character === "off") return "off";
  return isAvailable(s.character) ? s.character : DEFAULT_CHARACTER;
}

// Which secret character (if any) does this text unlock?
// Same text -> same hash. Case and extra spaces don't matter.
async function secretCharacterFor(text) {
  if (!crypto.subtle) return null; // only available on https:// or localhost
  const normalized = text.trim().toLowerCase().replace(/\s+/g, " ");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
  const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  return Object.keys(CHARACTERS).find(id => CHARACTERS[id].secret === hex) || null;
}

const settingsBtn = document.getElementById("settings-btn");
const settingsPanel = document.getElementById("settings-panel");
const bgOptions = document.getElementById("bg-options");
const fontOptions = document.getElementById("font-options");
const colorOptions = document.getElementById("color-options");
const sizeOptions = document.getElementById("size-options");
const characterOptions = document.getElementById("character-options");
const characterHint = document.getElementById("character-hint");
const settingsReset = document.getElementById("settings-reset");
const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')];
const themeMetaDefaults = themeMetas.map(m => m.content);

let settings = loadSettings();

function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY)) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// <input type="color"> only accepts "#rrggbb", but CSS colors can be
// written other ways (e.g. "#fff", "rgb(…)"). Let the browser convert.
function toHex(color) {
  const ctx = document.createElement("canvas").getContext("2d");
  ctx.fillStyle = color; // the canvas normalizes it to "#rrggbb"
  return ctx.fillStyle.startsWith("#") ? ctx.fillStyle : "#000000";
}

// Is this color dark? Uses perceived brightness (relative luminance), so
// we know whether text on top of it should be white or black.
function isDark(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.4;
}

// Settings -> the CSS variables to set on <html>
function settingsToVars(s) {
  const vars = {
    "--font": (FONTS[s.font] || FONTS.system).stack,
    "--fs": String((SIZES[s.size] || SIZES.default).scale),
  };
  if (s.bg) {
    const dark = isDark(s.bg);
    vars["--page-bg"] = s.bg;
    vars["--on-page"] = dark ? "#ffffff" : "#1c1c1e";
    vars["--on-page-muted"] = dark ? "rgba(255,255,255,0.7)" : "rgba(0,0,0,0.55)";
  }

  // Text colors you picked yourself win over the automatic ones, including
  // the header text that sits on the background.
  for (const group of COLOR_GROUPS) {
    const color = s[group.key];
    if (!color) continue;
    vars[group.cssVar] = color;
    if (group.cssVar === "--text") vars["--on-page"] = color;
    if (group.cssVar === "--muted") vars["--on-page-muted"] = color;
  }
  return vars;
}

const SETTING_VAR_NAMES = [
  "--font", "--fs", "--page-bg", "--on-page", "--on-page-muted",
  ...COLOR_GROUPS.map(g => g.cssVar),
];

// Put a set of variables on <html>, clearing any old ones first
function setVars(vars) {
  const root = document.documentElement.style;
  for (const name of SETTING_VAR_NAMES) root.removeProperty(name);
  for (const name in vars) root.setProperty(name, vars[name]);
}

// The theme's own value for a variable (what it is with no override)
function themeColor(cssVar) {
  const root = document.documentElement;
  const saved = root.style.getPropertyValue(cssVar);
  root.style.removeProperty(cssVar);
  const value = getComputedStyle(root).getPropertyValue(cssVar).trim();
  if (saved) root.style.setProperty(cssVar, saved);
  return value;
}

function applySettings() {
  const vars = settingsToVars(settings);
  setVars(vars);

  // Phone status bar color follows the background too
  themeMetas.forEach((m, i) => (m.content = settings.bg || themeMetaDefaults[i]));

  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    localStorage.setItem(SETTINGS_VARS_KEY, JSON.stringify(vars));
  } catch {}

  renderSettingsPanel();
  // Let other parts of the app react (e.g. start/stop the walking character)
  document.dispatchEvent(new CustomEvent("settingschange"));
}

function updateSetting(key, value) {
  settings = { ...settings, [key]: value };
  applySettings();
}

// Build the panel's options, marking the current choices
function renderSettingsPanel() {
  // Background swatches + a custom color picker
  bgOptions.innerHTML = "";
  for (const bg of BACKGROUNDS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch" + (bg.value ? "" : " swatch-default");
    if (bg.value) b.style.background = bg.value;
    b.title = bg.name;
    b.setAttribute("aria-label", `${bg.name} background`);
    b.setAttribute("aria-pressed", String(settings.bg === bg.value));
    b.addEventListener("click", () => updateSetting("bg", bg.value));
    bgOptions.appendChild(b);
  }
  const isCustom = settings.bg && !BACKGROUNDS.some(bg => bg.value === settings.bg);
  const custom = document.createElement("label");
  custom.className = "swatch swatch-custom";
  custom.title = "Custom color";
  custom.setAttribute("aria-pressed", String(!!isCustom));
  if (isCustom) custom.style.background = settings.bg;
  const picker = document.createElement("input");
  picker.type = "color";
  picker.value = settings.bg || "#dbeafe";
  picker.setAttribute("aria-label", "Custom background color");
  // "input" fires continuously while dragging in the picker = live preview
  picker.addEventListener("input", () => {
    settings = { ...settings, bg: picker.value };
    custom.style.background = picker.value;
    setVars(settingsToVars(settings));
  });
  picker.addEventListener("change", () => updateSetting("bg", picker.value)); // save
  custom.appendChild(picker);
  bgOptions.appendChild(custom);

  // Text colors: one row per color group
  colorOptions.innerHTML = "";
  for (const group of COLOR_GROUPS) {
    const row = document.createElement("div");
    row.className = "color-row";

    // A color circle; the real <input type="color"> sits invisibly on top
    const dot = document.createElement("label");
    dot.className = "color-dot";
    const current = settings[group.key] || themeColor(group.cssVar);
    dot.style.background = current;
    const input = document.createElement("input");
    input.type = "color";
    input.value = toHex(current);
    input.setAttribute("aria-label", `${group.name} color`);
    input.addEventListener("input", () => {
      settings = { ...settings, [group.key]: input.value };
      dot.style.background = input.value;
      setVars(settingsToVars(settings)); // live preview while dragging
    });
    input.addEventListener("change", () => updateSetting(group.key, input.value)); // save
    dot.appendChild(input);

    const text = document.createElement("div");
    text.className = "color-label";
    text.innerHTML = `<span class="color-name"></span><span class="color-desc"></span>`;
    text.firstChild.textContent = group.name;
    text.lastChild.textContent = group.desc;

    row.append(dot, text);

    // Undo button, only when this group has a custom color
    if (settings[group.key]) {
      const undo = document.createElement("button");
      undo.type = "button";
      undo.className = "color-reset";
      undo.textContent = "↺";
      undo.title = "Back to default";
      undo.setAttribute("aria-label", `Reset ${group.name} color`);
      undo.addEventListener("click", () => updateSetting(group.key, null));
      row.appendChild(undo);
    }
    colorOptions.appendChild(row);
  }

  // Fonts: each option is shown in its own font
  fontOptions.innerHTML = "";
  for (const [key, font] of Object.entries(FONTS)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "font-option";
    b.style.fontFamily = font.stack;
    b.textContent = font.name;
    b.setAttribute("aria-pressed", String(settings.font === key));
    b.addEventListener("click", () => updateSetting("font", key));
    fontOptions.appendChild(b);
  }

  // Walking character: "Off" + every character in characters.js, built
  // from that list so new characters appear here automatically. Locked
  // secrets show as 🔒 until unlocked.
  const current = activeCharacter(settings);
  const options = [["off", { name: "Off" }], ...Object.entries(CHARACTERS)];
  let lockedCount = 0;
  characterOptions.innerHTML = "";
  for (const [id, ch] of options) {
    const b = document.createElement("button");
    b.type = "button";
    if (id !== "off" && !isAvailable(id)) {
      lockedCount++;
      b.textContent = "🔒";
      b.disabled = true;
      b.title = "Locked: there's a secret to find";
      b.setAttribute("aria-label", "Locked secret character");
    } else {
      b.textContent = ch.emoji ? `${ch.emoji} ${ch.name}` : ch.name;
      b.setAttribute("aria-pressed", String(current === id));
      b.addEventListener("click", () => updateSetting("character", id));
    }
    characterOptions.appendChild(b);
  }
  // Up to 4 per row, then wrap
  characterOptions.style.gridTemplateColumns = `repeat(${Math.min(options.length, 4)}, 1fr)`;
  characterHint.textContent =
    lockedCount === 0 ? "" :
    lockedCount === 1 ? "🔒 One character is a secret. Can you find it?" :
    `🔒 ${lockedCount} characters are secrets. Can you find them?`;

  // Text size: S / M / L / XL
  sizeOptions.innerHTML = "";
  for (const [key, size] of Object.entries(SIZES)) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = size.name;
    b.title = size.label;
    b.setAttribute("aria-label", `${size.label} text`);
    b.setAttribute("aria-pressed", String(settings.size === key));
    b.addEventListener("click", () => updateSetting("size", key));
    sizeOptions.appendChild(b);
  }
}

// ---------- Opening and closing the panel ----------
function setPanelOpen(open) {
  // Rebuild the options each time it opens, so anything that changed
  // meanwhile (a character just unlocked or added) is listed
  if (open) renderSettingsPanel();
  settingsPanel.hidden = !open;
  settingsBtn.setAttribute("aria-expanded", String(open));
}

settingsBtn.addEventListener("click", () => setPanelOpen(settingsPanel.hidden));
settingsReset.addEventListener("click", () => {
  settings = { ...DEFAULT_SETTINGS };
  applySettings();
});

// Close when clicking outside the panel, or pressing Escape
document.addEventListener("pointerdown", e => {
  if (!settingsPanel.hidden && !settingsPanel.contains(e.target) && !settingsBtn.contains(e.target)) {
    setPanelOpen(false);
  }
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !settingsPanel.hidden) {
    setPanelOpen(false);
    settingsBtn.focus();
  }
});

applySettings();

// ---------- Offline support ----------
// Register the service worker (sw.js), which caches the app's files so it
// opens with no internet. Requires HTTPS (or localhost).
// updateViaCache: "none" = always check the site for a newer sw.js,
// never a copy from the browser's HTTP cache.
let swRegistration = null;
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register("sw.js", { updateViaCache: "none" })
    .then(reg => (swRegistration = reg))
    .catch(err => console.warn("Service worker registration failed:", err));
}

// =============================================================
// Automatic updates (iPhone + Android)
//
// Home-screen apps are usually RESUMED from memory, not relaunched, so
// the page never reloads by itself and never sees new code you pushed.
// So whenever the app comes back to the screen (and every 30 minutes
// while it's open), we ask the site whether its files changed. If they
// did, we reload, at a moment when it won't interrupt you.
//
// "Changed" = the file's ETag / Last-Modified headers differ from when
// this page loaded. We use HEAD requests: headers only, no file contents,
// so a check costs almost no data.
// =============================================================

const UPDATE_FILES = ["./", "app.js", "style.css", "characters.js"];
const UPDATE_CHECK_EVERY_MS = 30 * 60 * 1000;

let loadedVersion = null; // fingerprint of the files this page is running

async function siteVersion() {
  const parts = await Promise.all(
    UPDATE_FILES.map(async url => {
      const res = await fetch(url, { method: "HEAD", cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.headers.get("etag") || res.headers.get("last-modified") || "";
    })
  );
  return parts.join("|");
}

// Reloading mid-typing or mid-drag would lose what you're doing
function safeToReload() {
  return (
    !drag &&
    settingsPanel.hidden &&
    !document.querySelector(".edit-input") &&
    input.value.trim() === ""
  );
}

async function checkForUpdate() {
  if (!navigator.onLine) return;
  swRegistration?.update().catch(() => {}); // also pick up a new sw.js
  let current;
  try {
    current = await siteVersion();
  } catch {
    return; // offline or site unreachable: try again next time
  }
  if (loadedVersion === null) {
    // We started offline, so we don't know which version is on screen.
    // Reload once to be sure we're running the latest.
    loadedVersion = current;
    if (sessionStorage.getItem("updated") !== "pending") reloadForUpdate();
    return;
  }
  if (current !== loadedVersion) reloadForUpdate();
}

function reloadForUpdate() {
  if (!safeToReload()) return; // try again at the next check
  try { sessionStorage.setItem("updated", "pending"); } catch {}
  location.reload();
}

// A short message at the bottom of the screen
function showToast(message, ms = 2500) {
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.setAttribute("role", "status");
  toast.style.animationDuration = `${ms}ms`;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), ms);
}

// After an update reload, briefly say so
function showUpdatedToast() {
  let flag = null;
  try {
    flag = sessionStorage.getItem("updated");
    sessionStorage.removeItem("updated");
  } catch {}
  if (flag === "pending") showToast("App updated ✓");
}

// Remember which version we loaded, then keep checking
siteVersion()
  .then(v => (loadedVersion = v))
  .catch(() => {}); // started offline: loadedVersion stays null
showUpdatedToast();

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkForUpdate(); // the app was just reopened
});
setInterval(() => {
  if (!document.hidden) checkForUpdate();
}, UPDATE_CHECK_EVERY_MS);

// Another copy of the app (another tab, or the home-screen app) changed
// the tasks: show its changes here right away. Not mid-drag or mid-edit,
// which a redraw would interrupt; those re-read storage when they finish.
window.addEventListener("storage", e => {
  if (e.key !== STORAGE_KEY && e.key !== null) return;
  tasks = load();
  if (!drag && !document.querySelector(".edit-input")) render();
});

// =============================================================
// Walking character engine (header)
//
// Works for EVERY character in characters.js; nothing in here is
// specific to one of them. It:
//   1. builds the character's element (a sprite sheet or an SVG drawing)
//      inside #character-stage,
//   2. walks it back and forth at its `speed`, resting `pauseMs` at each
//      end, and flips it (scaleX(-1)) to face the other way,
//   3. makes it hop and float a heart when tapped,
//   4. swaps characters when Settings change, and stops all animation
//      work when "Off" is chosen or Reduce Motion is on.
//
// Element structure:
//   <button class="character">        moves (--x), faces (--dir), hops
//     <div class="character-body">     the look: sprite frames or SVG
// Keeping them separate lets the walk-frame animation (body) and the hop
// (button) run at the same time without overriding each other.
// =============================================================
const characterStage = document.getElementById("character-stage");
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

let walking = null; // the character on screen: { id, ch, el } or null
let walkX = 0;      // position from the left edge of the stage, px
let walkDir = 1;    // 1 = walking right, -1 = walking left
let walkLastTime = 0;
let restUntil = 0;  // while resting at an end: when to turn and go again
let walkFrame = null;

// Image URLs end up inside CSS url("..."). Only allow our own files or
// image data (what user-added characters will use), nothing that could
// break out of the quotes.
function safeImageUrl(src) {
  const ok = /^data:image\/(png|gif|webp|jpeg);base64,[a-z0-9+/=]+$/i.test(src) || /^[\w\-./]+$/.test(src);
  return ok ? src : "";
}

function buildCharacter(id, ch) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = `character character-${id}` + (ch.outline ? " character-outline" : "");
  el.setAttribute("aria-label", `Pet the ${ch.name}`);

  const body = document.createElement("div");
  body.className = "character-body";
  body.style.width = `${ch.width}px`;
  body.style.height = `${ch.height}px`;

  if (ch.type === "sprite") {
    body.classList.add("character-sprite");
    body.style.backgroundImage = `url("${safeImageUrl(ch.src)}")`;
    body.style.setProperty("--w", `${ch.width}px`);
    body.style.setProperty("--h", `${ch.height}px`);
    body.style.setProperty("--frames", ch.frames);
    body.style.setProperty("--cycle", `${ch.cycleMs}ms`);
  } else if (ch.type === "svg") {
    // Only ever for drawings written in characters.js (trusted code);
    // user-added characters must be sprites.
    body.innerHTML = ch.svg;
  }

  el.appendChild(body);
  el.addEventListener("click", () => petCharacter());
  return el;
}

// Show the character chosen in Settings (or none), starting at the left
function syncCharacter() {
  const id = activeCharacter(settings);
  if (walking?.id === id) return;

  // Take the old one off the stage and stop its loop
  if (walking) walking.el.remove();
  cancelAnimationFrame(walkFrame);
  walkFrame = null;
  walking = null;
  if (id === "off") return;

  const ch = CHARACTERS[id];
  walking = { id, ch, el: buildCharacter(id, ch) };
  walkX = 0;
  walkDir = 1;
  restUntil = 0;
  walkLastTime = 0;
  walking.el.style.setProperty("--x", "0px");
  walking.el.style.setProperty("--dir", 1);
  characterStage.appendChild(walking.el);

  if (!reduceMotion.matches) walkFrame = requestAnimationFrame(walkTick);
}

function walkTick(time) {
  walkFrame = requestAnimationFrame(walkTick);
  const { ch, el } = walking;
  if (!walkLastTime) walkLastTime = time;
  // Seconds since the last frame, capped so it doesn't teleport after the
  // app was in the background (the browser pauses this loop meanwhile).
  const dt = Math.min((time - walkLastTime) / 1000, 0.04);
  walkLastTime = time;

  // Resting at an end: wait, then turn around and set off again
  if (restUntil) {
    if (time < restUntil) return;
    restUntil = 0;
    el.classList.remove("resting");
    el.style.setProperty("--dir", walkDir);
  }

  const maxX = Math.max(0, characterStage.clientWidth - el.offsetWidth);
  walkX += walkDir * ch.speed * dt;

  // Reached the end it was walking toward?
  if ((walkDir === 1 && walkX >= maxX) || (walkDir === -1 && walkX <= 0)) {
    walkX = Math.min(Math.max(walkX, 0), maxX);
    walkDir = -walkDir; // the way it will go next
    if (ch.pauseMs) {
      restUntil = time + ch.pauseMs; // turn after the rest
      el.classList.add("resting");   // legs stop while resting
    } else {
      el.style.setProperty("--dir", walkDir); // turn right away
    }
  }
  el.style.setProperty("--x", `${walkX}px`);
}

// Tapped: hop + a heart floating up from where it stands
function petCharacter() {
  const { el } = walking;
  // Restart the hop even if it's still running: remove the class, force
  // the browser to notice (reading offsetWidth), then add it again.
  el.classList.remove("petted");
  void el.offsetWidth;
  el.classList.add("petted");
  setTimeout(() => el.classList.remove("petted"), 500);

  const heart = document.createElement("span");
  heart.className = "character-heart";
  heart.textContent = "❤️";
  heart.style.left = `${walkX + el.offsetWidth / 2}px`;
  characterStage.appendChild(heart);
  heart.addEventListener("animationend", () => heart.remove());
}

document.addEventListener("settingschange", syncCharacter);
// Reduce Motion switched on/off while the app is open: rebuild
reduceMotion.addEventListener?.("change", () => {
  walking = null;
  characterStage.innerHTML = "";
  syncCharacter();
});
syncCharacter();

// ---------- Start ----------
carryOverUnfinished();
render();
