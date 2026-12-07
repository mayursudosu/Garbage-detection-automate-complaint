-- CleanStreet Supabase Schema (Postgres + Storage + RLS)
-- Run this once in: Supabase Dashboard -> SQL Editor -> New Query

-- 1. Complaints table
create table if not exists public.complaints (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Roadside garbage reported via photo',
  ward text not null default 'Pending Ward Lookup',
  address text not null default '',
  lat double precision not null,
  lon double precision not null,
  accuracy_m double precision,
  location jsonb not null default '{}'::jsonb,
  photo_path text,
  -- Multi-photo complaints: all photo object paths (photo_path = first entry, kept for back-compat)
  photo_paths jsonb not null default '[]'::jsonb,
  priority text not null default 'not_rated' check (priority in ('low', 'medium', 'high', 'not_rated')),
  volume_band text not null default 'Pending AI Check',
  status text not null default 'ongoing' check (status in ('ongoing', 'awaiting_ack', 'reopened', 'resolved', 'closed_unverified')),
  authority_note text not null default 'Queued for SAM 3 detection.',
  acknowledgment jsonb,

  -- AI worker queue & output columns
  browser_gps jsonb,
  manual_pin jsonb,
  processing_status text not null default 'pending' check (processing_status in ('pending', 'processing', 'completed', 'failed')),
  processing_started_at timestamptz,
  processing_attempts integer not null default 0,
  processing_error text,
  garbage_detected boolean,
  reportable_garbage boolean,
  needs_review boolean not null default false,
  ai_result jsonb,
  complaint_draft jsonb,
  draft_status text not null default 'none' check (draft_status in ('none', 'draft', 'approved', 'filed')),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_complaints_user_created on public.complaints (user_id, created_at desc);
create index if not exists idx_complaints_processing_status on public.complaints (processing_status, created_at asc);

-- Idempotent migrations (safe to re-run on an existing DB)

-- Multi-photo support: every photo path attached to the complaint
alter table public.complaints add column if not exists photo_paths jsonb not null default '[]'::jsonb;

update public.complaints
set photo_paths = jsonb_build_array(photo_path)
where photo_path is not null
  and (photo_paths is null or photo_paths = '[]'::jsonb);

-- Stale-job recovery: attempt counter for jobs that crash the worker
alter table public.complaints add column if not exists processing_attempts integer not null default 0;
alter table public.complaints add column if not exists complaint_draft jsonb;
alter table public.complaints add column if not exists draft_status text not null default 'none'
  check (draft_status in ('none', 'draft', 'approved', 'filed'));

-- Auto-update updated_at timestamp
create or replace function public.set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_complaints_updated_at on public.complaints;
create trigger trg_complaints_updated_at
before update on public.complaints
for each row execute function public.set_updated_at();

-- 2. Row-Level Security (RLS)
alter table public.complaints enable row level security;

drop policy if exists "Users can view own complaints" on public.complaints;
create policy "Users can view own complaints"
  on public.complaints for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own complaints" on public.complaints;
create policy "Users can insert own complaints"
  on public.complaints for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own complaints" on public.complaints;
create policy "Users can update own complaints"
  on public.complaints for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 2b. Column guard for citizen writes.
-- RLS above decides WHICH rows a citizen may touch; this trigger decides WHICH
-- columns. Citizens (roles anon/authenticated) cannot set AI output, priority,
-- processing state or photo paths outside their own folder. The worker
-- (service_role) and the admin security-definer functions (run as the owner)
-- are not affected.
create or replace function public.guard_citizen_complaint_write()
returns trigger
language plpgsql
as $$
declare
  p text;
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- Every photo must live in the caller's own storage folder.
    if new.photo_path is not null and split_part(new.photo_path, '/', 1) <> auth.uid()::text then
      raise exception 'photo_path must be inside your own folder';
    end if;
    if jsonb_typeof(coalesce(new.photo_paths, '[]'::jsonb)) <> 'array' then
      raise exception 'photo_paths must be an array';
    end if;
    for p in select jsonb_array_elements_text(coalesce(new.photo_paths, '[]'::jsonb)) loop
      if split_part(p, '/', 1) <> auth.uid()::text then
        raise exception 'photo_paths must be inside your own folder';
      end if;
    end loop;

    -- Server-owned fields always start from their defaults.
    new.priority := 'not_rated';
    new.status := 'ongoing';
    new.processing_status := 'pending';
    new.processing_started_at := null;
    new.processing_attempts := 0;
    new.processing_error := null;
    new.garbage_detected := null;
    new.reportable_garbage := null;
    new.needs_review := false;
    new.ai_result := null;
    new.complaint_draft := null;
    new.draft_status := 'none';
    new.acknowledgment := null;
    new.created_at := now();
    return new;
  end if;

  -- UPDATE: everything except the citizen-editable fields is pinned to OLD.
  new.id := old.id;
  new.code := old.code;
  new.user_id := old.user_id;
  new.title := old.title;
  new.lat := old.lat;
  new.lon := old.lon;
  new.accuracy_m := old.accuracy_m;
  new.location := old.location;
  new.photo_path := old.photo_path;
  new.photo_paths := old.photo_paths;
  new.priority := old.priority;
  new.volume_band := old.volume_band;
  new.browser_gps := old.browser_gps;
  new.manual_pin := old.manual_pin;
  new.processing_status := old.processing_status;
  new.processing_started_at := old.processing_started_at;
  new.processing_attempts := old.processing_attempts;
  new.processing_error := old.processing_error;
  new.garbage_detected := old.garbage_detected;
  new.reportable_garbage := old.reportable_garbage;
  new.needs_review := old.needs_review;
  new.ai_result := old.ai_result;
  new.created_at := old.created_at;

  -- Citizens may only acknowledge: confirm cleaned (resolved) or reopen.
  if new.status is distinct from old.status and new.status not in ('resolved', 'reopened') then
    raise exception 'Citizens can only mark a complaint resolved or reopened';
  end if;

  -- Draft fields are editable only once the worker has produced a draft.
  if old.complaint_draft is null then
    new.complaint_draft := null;
    new.draft_status := old.draft_status;
  elsif new.draft_status = 'none' then
    new.draft_status := old.draft_status;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_complaints_guard_citizen on public.complaints;
create trigger trg_complaints_guard_citizen
before insert or update on public.complaints
for each row execute function public.guard_citizen_complaint_write();

-- 3. Private Storage Bucket for complaint photos & AI overlays
insert into storage.buckets (id, name, public)
values ('complaint-photo', 'complaint-photo', false)
on conflict (id) do nothing;

drop policy if exists "Authenticated users upload own complaint photos" on storage.objects;
create policy "Authenticated users upload own complaint photos"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'complaint-photo'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Authenticated users read complaint photos and results" on storage.objects;
create policy "Authenticated users read complaint photos and results"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'complaint-photo'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or (storage.foldername(name))[1] = 'results'
    )
  );

-- 4. Admin portal (govt officials): dedicated accounts, server-verified login,
--    and RPCs that return every user's data. Nothing here is reachable from the
--    citizen-facing page; the portal lives behind a hidden URL.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.admins (
  id uuid primary key default gen_random_uuid(),
  username text unique not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);

-- Lock the table down: no direct reads/writes, only the security-definer functions below.
alter table public.admins enable row level security;
revoke all on public.admins from anon, authenticated;

-- Verifies an admin account. Raises on failure so callers can bail out early.
create or replace function public.admin_check_actor(p_actor_username text, p_actor_password text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not exists (
    select 1 from public.admins a
    where a.username = p_actor_username
      and a.password_hash = crypt(p_actor_password, a.password_hash)
  ) then
    raise exception 'Invalid admin credentials';
  end if;
end;
$$;

-- Login: returns the admin's id/name when the password matches, nothing otherwise.
create or replace function public.admin_authenticate(p_username text, p_password text)
returns table (admin_id uuid, admin_name text)
language sql
security definer
set search_path = public, extensions
as $$
  select a.id, a.username
  from public.admins a
  where a.username = p_username
    and a.password_hash = crypt(p_password, a.password_hash);
$$;

-- Add a new admin (only an already-signed-in admin can do this).
create or replace function public.admin_create_admin(
  p_actor_username text, p_actor_password text,
  p_new_username text, p_new_password text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_actor_username, p_actor_password);
  if p_new_username is null or length(trim(p_new_username)) < 3 then
    raise exception 'Username must be at least 3 characters';
  end if;
  if p_new_password is null or length(p_new_password) < 6 then
    raise exception 'Password must be at least 6 characters';
  end if;
  insert into public.admins (username, password_hash)
  values (trim(p_new_username), crypt(p_new_password, gen_salt('bf')))
  on conflict (username) do nothing;
  return found;
end;
$$;

create or replace function public.admin_list_admins(p_actor_username text, p_actor_password text)
returns table (admin_id uuid, admin_name text, admin_created_at timestamptz)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_actor_username, p_actor_password);
  return query
  select a.id, a.username, a.created_at from public.admins a order by a.created_at;
end;
$$;

-- Every citizen account (read straight from auth.users by the function owner).
create or replace function public.admin_list_users(
  p_actor_username text, p_actor_password text,
  p_user_id uuid default null
)
returns table (
  user_id uuid, user_email text, signed_up_at timestamptz, last_signed_in timestamptz,
  complaint_count bigint, open_complaints bigint, resolved_complaints bigint
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_actor_username, p_actor_password);
  return query
  select u.id, u.email, u.created_at, u.last_sign_in_at,
         count(c.id),
         count(c.id) filter (where c.status in ('ongoing', 'awaiting_ack', 'reopened')),
         count(c.id) filter (where c.status in ('resolved', 'closed_unverified'))
  from auth.users u
  left join public.complaints c on c.user_id = u.id
  where p_user_id is null or u.id = p_user_id
  group by u.id, u.email, u.created_at, u.last_sign_in_at
  order by u.created_at desc;
end;
$$;

-- Every complaint, all columns, optionally filtered by citizen or free text.
create or replace function public.admin_list_complaints(
  p_actor_username text, p_actor_password text,
  p_user_id uuid default null, p_search text default null
)
returns setof public.complaints
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_actor_username, p_actor_password);
  return query
  select * from public.complaints c
  where (p_user_id is null or c.user_id = p_user_id)
    and (
      p_search is null or length(trim(p_search)) = 0
      or c.code ilike '%' || p_search || '%'
      or c.address ilike '%' || p_search || '%'
      or c.ward ilike '%' || p_search || '%'
      or c.title ilike '%' || p_search || '%'
    )
  order by c.created_at desc;
end;
$$;

-- Move a complaint between statuses (mark cleaned, reopen, close).
create or replace function public.admin_set_status(
  p_actor_username text, p_actor_password text,
  p_code text, p_new_status text,
  p_authority_note text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_actor_username, p_actor_password);
  if p_new_status not in ('ongoing', 'awaiting_ack', 'reopened', 'resolved', 'closed_unverified') then
    raise exception 'Invalid status %', p_new_status;
  end if;
  update public.complaints
  set status = p_new_status,
      authority_note = coalesce(p_authority_note, authority_note)
  where code = p_code;
  return found;
end;
$$;

-- The anon key may call these (they verify the admin password themselves);
-- everything else on the table stays locked.
revoke execute on function public.admin_authenticate(text, text) from public;
grant execute on function public.admin_authenticate(text, text) to anon, authenticated;
grant execute on function public.admin_check_actor(text, text) to anon, authenticated;
grant execute on function public.admin_create_admin(text, text, text, text) to anon, authenticated;
grant execute on function public.admin_list_admins(text, text) to anon, authenticated;
grant execute on function public.admin_list_users(text, text, uuid) to anon, authenticated;
grant execute on function public.admin_list_complaints(text, text, uuid, text) to anon, authenticated;
grant execute on function public.admin_set_status(text, text, text, text, text) to anon, authenticated;
