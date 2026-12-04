# Supabase task sync — design

Date: 2026-12-04

## Intent

The task tracker keeps every task in `localStorage` on one device. The owner
wants the same list on their phone and laptop, and a server copy so tasks
survive iOS clearing site data or a lost phone. They will use it alone first,
then family members will each get their own account.

This is also the owner's first backend: the code and the Supabase setup should
be easy to follow (the existing code is heavily commented in plain language;
keep that style).

## Goals

- Sign in with email + password, inside the app.
- Tasks sync between all devices signed in to the same account.
- The app keeps working offline exactly as today; changes made offline are sent
  when the connection returns.
- Each account sees only its own tasks, enforced by the database
  (row-level security), so family members can sign up later with no changes.
- Tasks already on a device are uploaded the first time that device signs in.

## Non-goals (for now)

- Syncing settings, unlocked characters, or cached weather (stay per device).
- Shared lists between family members.
- Live push updates while two devices are open side by side (Supabase
  Realtime). Syncing when the app is opened/foregrounded is enough.
- Password reset from inside the app (can be done from the Supabase dashboard).
- Google / Apple sign-in, magic links.
- Push reminders, AI features.

## Anti-goals (failure even if it "works")

- Losing a task. Any sync bug must err toward keeping data (a task that
  reappears is acceptable; one that vanishes is not).
- The app needing a connection or an account to work. Signed out = today's app.
- One family member seeing another's tasks.
- The secret key (`sb_secret_...`) or database password anywhere in the repo.

## Constraints

- Plain HTML/CSS/JS, no build step, served as static files. Hosting is
  **undecided** (moving off GitHub Pages). Nothing in this design may depend on
  a particular host; it needs only a static host with HTTPS (required for the
  service worker and home-screen install). Until then, develop and test on
  `http://localhost`.
  Scripts are loaded with `<script defer>` in `index.html`.
- Installed as an iPhone home-screen app (PWA). Magic links would open Safari
  instead of the app, hence email + password.
- Supabase Free plan: the project pauses after about a week without activity.
- Supabase project URL: `https://pfbsylmimdzebbiczuon.supabase.co`.
  Publishable key (safe in client code): `sb_publishable_OL77imuNnfEwhmK96rHEnQ_1xXMj4Hf`.

## Approaches considered

- **A. One row per task (chosen).** A `tasks` table, one row per task, each
  tagged with its owner. Changes merge per task, so offline edits on two
  devices both survive unless they touch the same task. Readable in the Table
  Editor; leaves room for shared lists later. Costs more code (an offline
  change queue and merge).
- **B. Whole list as one JSON blob per user.** Little code, but whichever
  device saves last overwrites the whole list, which drops changes. Rejected.
- **C. Server only, drop localStorage.** Breaks offline use. Rejected.

## Design

### Database (one SQL script the owner pastes into the SQL Editor)

Table `public.tasks`:

| column       | type          | notes |
|--------------|---------------|-------|
| `user_id`    | uuid          | default `auth.uid()`, references `auth.users` on delete cascade |
| `id`         | text          | the app's existing task id (`crypto.randomUUID()`) |
| `text`       | text          | |
| `done`       | boolean       | |
| `day`        | text          | `"YYYY-MM-DD"`, same as the app (local date, kept as text to avoid timezone conversion) |
| `position`   | double precision | order within its day |
| `created_at` | text          | `"YYYY-MM-DD"`, as the app stores `createdAt` |
| `done_at`    | text, null    | as the app stores `doneAt` |
| `updated_at` | timestamptz   | set by the **client** when the task changes; decides which version wins a merge |
| `deleted`    | boolean       | default false. Deleting marks the row instead of removing it, so other devices learn about the delete |
| `synced_at`  | timestamptz   | set by the **server** (trigger, `now()`) on every insert/update; used as the "what changed since I last looked" cursor, so device clock differences can't make a pull miss rows |

Primary key `(user_id, id)`. Index on `(user_id, synced_at)`.

Row-level security on, with select / insert / update policies allowing a row
only when `user_id = auth.uid()`. No delete policy (the app never hard-deletes).

A "newest wins" trigger on update: if the incoming `updated_at` is older than
the stored one, keep the stored row unchanged (but still bump `synced_at` so
the pushing device pulls the newer version back). Without this, a device
pushing an old offline edit would overwrite a newer one from another device.

### Client library

Keep a pinned copy of the `@supabase/supabase-js` v2 browser bundle in the repo
(e.g. `vendor/supabase.js`), loaded with `<script defer>` before `app.js`, and
added to the service worker's `FILES` list (bump `CACHE`). Reason: the service
worker only caches same-origin files, and the app must start offline.

### Code layout

A new file `sync.js` (loaded between `supabase.js` and `app.js`, or after
`app.js` — builder's call) holds the Supabase client, sign-in/out, and sync.
`app.js` changes stay small: each action that changes a task marks it changed
and asks for a sync.

### Local data

- Each task object gains `position`, `updatedAt` (ISO time), and `deleted`.
  `load()` migrates existing tasks (position from current order, `updatedAt` =
  now, `deleted` = false).
- Deleted tasks stay in the array with `deleted: true` and are hidden from the
  UI (`visibleTasks()` and any other reader must skip them). Tombstones that
  have been pushed can be pruned after some time (builder's call, e.g. 30 days).
- An "outbox": the set of task ids changed since the last successful push,
  saved in `localStorage` so it survives reloads.
- The last pull cursor (highest `synced_at` seen) saved in `localStorage`.
- Ordering: the app currently orders by array position. Switch to sorting by
  `position`; whenever a day's order changes (add, toggle, drag), renumber
  that day's tasks and mark the ones whose position changed.
- Every place that changes a task (`addTask`, `toggleTask`, `deleteTask`,
  `editTask`, drag `moveTask`, `carryOverUnfinished`, migration) sets
  `updatedAt` and adds the id to the outbox.

### Sync

When signed in, run a sync: on app start, when the app comes back to the
foreground (`visibilitychange`), on the browser `online` event, and shortly
after any change (debounced, ~1–2 s). One sync at a time.

1. **Push**: upsert every outbox task to Supabase. On success, remove those ids
   from the outbox (only ids not changed again meanwhile).
2. **Pull**: fetch rows with `synced_at` greater than the saved cursor
   (on first sign-in: all rows). For each row: if there's no local copy, or the
   row's `updated_at` is newer than the local `updatedAt`, take the row;
   otherwise keep the local version and put its id back in the outbox so it
   gets pushed. Save the new cursor.
3. Save to localStorage and re-render.

Failures (offline, project paused, network error) leave the outbox untouched
and are retried on the next trigger.

When signed in, `carryOverUnfinished()` runs only after the first successful
pull of the session, so a device opening in a new week doesn't overwrite a
completion or delete made on another device with its stale copy. (If offline,
carry-over waits; worst case a task reappears, which is acceptable.) The existing `storage` event / second-tab
logic keeps working on the local copy.

### First sign-in on a device

Every local task goes into the outbox, then a normal sync runs. Result: the
device's tasks and the account's tasks are merged; nothing is replaced.

### Sign-out

Clears local tasks, outbox and cursor, after one last push attempt; if the
outbox can't be pushed (offline), warn and ask before signing out, since those
changes would be lost. (Matters once family members might share a device.)

### Session ending on its own (builder's-call decision, owner can override)

Supabase can sign the app out by itself (session expired after a long
offline stretch, account removed in the dashboard). In that case the app does
**not** clear anything: local tasks and the outbox stay. The app stores which
account owns the local data (user id) next to the outbox.

- Next sign-in to the **same** account: push the pending changes as normal.
- Sign-in to a **different** account with leftover tasks from the old one:
  ask "This device has tasks from another account. Add them to this account,
  or remove them from this device?" Never upload them silently.

### Account UI

A new "Account" section in the existing Settings panel:

- Signed out: email, password, "Sign in" and "Create account" buttons, and a
  line saying the app works without an account.
- Signed in: the email, a status line ("Synced just now" / "Offline — changes
  will sync later" / "Can't reach server"), and "Sign out".
- Errors shown in plain words (wrong password, email not confirmed yet, etc.).

Supabase keeps the session in localStorage and refreshes it itself.

### Supabase dashboard setup (owner does this, with instructions)

1. Run the SQL script in the SQL Editor.
2. Authentication → URL Configuration: set the Site URL to the app's address,
   so confirmation emails link back correctly. For now that's the localhost
   address used for testing; change it once hosting is chosen. (This is the
   only place the hosting choice touches the backend.)
3. Email confirmation stays on (Supabase default): after "Create account" the
   app says to check email; the link confirms in Safari, then you sign in in
   the app.

## Left to the builder

- Exact supabase-js version (pin a specific 2.x).
- Debounce timing, tombstone pruning age, status-line wording and styling
  (match the existing Settings panel).
- How `sync.js` and `app.js` share state (globals are fine; matches the
  existing code).
- Whether to add a small manual "Sync now" button.
