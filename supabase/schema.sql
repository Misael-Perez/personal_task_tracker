-- =============================================================
-- Database setup for task sync
--
-- How to use: Supabase dashboard -> SQL Editor -> New query -> paste
-- this whole file -> Run. It's safe to run again later (it replaces
-- what it made instead of failing or duplicating).
-- =============================================================


-- 1. The table: one row per task, per person.
create table if not exists public.tasks (
  -- Who owns the task. Filled in automatically with whoever is signed
  -- in. If that account is deleted, their tasks are deleted with it.
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  id         text not null,               -- the app's own task id
  text       text not null default '',
  done       boolean not null default false,
  day        text not null,               -- "YYYY-MM-DD", the list it's on
  position   double precision not null default 0,  -- order within the day
  created_at text,                        -- "YYYY-MM-DD"
  done_at    text,                        -- "YYYY-MM-DD" or empty
  updated_at timestamptz not null,        -- when it was last changed (set by the app)
  deleted    boolean not null default false,  -- deleted tasks are kept, marked, so other devices hear about it
  synced_at  timestamptz not null default now(), -- when the server last saved it (set here, below)
  primary key (user_id, id)
);

-- Makes "give me my rows changed since X" fast.
create index if not exists tasks_user_synced_idx on public.tasks (user_id, synced_at);


-- 2. Privacy: Row Level Security. With it on, nobody can read or change
-- any row unless a policy below allows it. Each policy only allows rows
-- whose user_id is the signed-in person's own id.
alter table public.tasks enable row level security;

drop policy if exists "Read own tasks" on public.tasks;
create policy "Read own tasks" on public.tasks
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Add own tasks" on public.tasks;
create policy "Add own tasks" on public.tasks
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Change own tasks" on public.tasks;
create policy "Change own tasks" on public.tasks
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- (No delete policy on purpose: the app never truly deletes rows.)

-- Let the app reach the table at all. Supabase doesn't open new tables
-- to the app by default: signed-in people ("authenticated") get read,
-- add and change, and the policies above still limit them to their own
-- rows. People who aren't signed in ("anon") get nothing.
grant select, insert, update on table public.tasks to authenticated;
grant select, insert, update, delete on table public.tasks to service_role;


-- 3. Runs before every save:
--   - stamps synced_at with the server's clock, so devices can ask for
--     "everything changed since I last looked" without trusting their
--     own clocks;
--   - "newest wins": if a device sends an OLDER version of a task than
--     the one already saved (e.g. a phone that was offline for a while),
--     keep the saved one. synced_at still moves forward, so that phone
--     downloads the newer version on its next sync.
create or replace function public.tasks_before_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then
    new := old;
  end if;
  new.synced_at := now();
  return new;
end;
$$;

drop trigger if exists tasks_before_write on public.tasks;
create trigger tasks_before_write
  before insert or update on public.tasks
  for each row execute function public.tasks_before_write();
