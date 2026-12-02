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
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
  } catch {
    return []; // corrupted or unavailable storage -> start empty
  }
  // Migration: tasks saved before per-day lists existed have no `day`.
  // Back then, unfinished tasks carried over (so they belong on today)
  // and finished ones showed on the day they were finished.
  for (const t of saved) {
    if (!t.day) t.day = t.done && t.doneAt ? t.doneAt : dayKey();
  }
  return saved;
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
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
function visibleTasks() {
  return tasks.filter(t => t.day === selectedDay);
}

// ---------- Ordering helpers ----------
// Ranks only cover the selected day's tasks. These helpers let us reorder
// that day's list and write it back, leaving other days untouched.
function setVisibleOrder(visible) {
  const ids = new Set(visible.map(t => t.id));
  tasks = tasks.filter(t => !ids.has(t.id)).concat(visible);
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
  const task = {
    id: makeId(),
    text,
    done: false,
    day: selectedDay, // added to whichever day you're looking at
    createdAt: dayKey(),
    doneAt: null,
  };
  const visible = visibleTasks();
  placeAfterUnfinished(visible, task); // new task = highest unfinished rank
  setVisibleOrder(visible);
  justAddedId = task.id;
  save();
  render();
}

function toggleTask(id) {
  const visible = visibleTasks();
  const index = visible.findIndex(t => t.id === id);
  if (index === -1) return;
  const [task] = visible.splice(index, 1); // take it out of its spot

  task.done = !task.done;
  task.doneAt = task.done ? dayKey() : null;

  if (task.done) visible.push(task);          // done -> bottom, highest rank
  else placeAfterUnfinished(visible, task);   // undone -> highest unfinished rank

  setVisibleOrder(visible);
  save();
  renderAnimated();
}

function deleteTask(id) {
  tasks = tasks.filter(t => t.id !== id);
  save();
  render();
}

function editTask(id, text) {
  const task = tasks.find(t => t.id === id);
  if (task) task.text = text;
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
    animateDrop(list.querySelector(`[data-id="${justAddedId}"]`));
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
    btn.classList.toggle("has-tasks", tasks.some(t => t.day === key));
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
  // Only skip when typing in a text box (not e.g. a focused checkbox)
  if (e.target.matches?.('input[type="text"], textarea')) return;
  if (e.key === "ArrowLeft") changeDay(-1);
  if (e.key === "ArrowRight") changeDay(1);
});

// ---------- Events ----------
form.addEventListener("submit", e => {
  e.preventDefault(); // stop the browser from reloading the page
  const text = input.value.trim();
  if (!text) return;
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

  if (newIndex !== startIndex) moveTask(startIndex, newIndex);
  render(); // redraw everything in the new order (clears all transforms)

  // Smooth landing (FLIP again): start the row where it was dropped and
  // glide it into its real slot.
  const landed = list.querySelector(`[data-id="${id}"]`);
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
function moveTask(from, to) {
  const visible = visibleTasks();
  const [moved] = visible.splice(from, 1); // take it out...
  visible.splice(to, 0, moved);            // ...and insert it at the new spot
  setVisibleOrder(visible);
  save();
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
      beginDrag(li, pending.y);
      pending = null;
    }, HOLD_MS),
  };
}, { passive: true });

// passive: false is required so preventDefault() can stop the page
// from scrolling while a task is being dragged.
document.addEventListener("touchmove", e => {
  const t = e.touches[0];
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

// ---------- Offline support ----------
// Register the service worker (sw.js), which caches the app's files so it
// opens with no internet. Requires HTTPS (or localhost).
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(err => {
    console.warn("Service worker registration failed:", err);
  });
}

// ---------- Start ----------
render();
