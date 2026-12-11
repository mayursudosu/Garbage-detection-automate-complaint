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

-- Duplicate detection: a report near an open complaint is linked to it
alter table public.complaints add column if not exists duplicate_of uuid references public.complaints(id) on delete set null;
alter table public.complaints add column if not exists duplicate_of_code text;
alter table public.complaints add column if not exists duplicate_distance_m double precision;
create index if not exists idx_complaints_duplicate_of on public.complaints (duplicate_of);
create index if not exists idx_complaints_open_lat_lon on public.complaints (lat, lon)
  where duplicate_of is null and status in ('ongoing', 'awaiting_ack', 'reopened');

-- Automatic e-mail to the authority (sent by the worker over SMTP)
alter table public.complaints add column if not exists email_status text not null default 'none';
alter table public.complaints drop constraint if exists complaints_email_status_check;
alter table public.complaints add constraint complaints_email_status_check
  check (email_status in ('none', 'queued', 'sending', 'sent', 'failed', 'skipped'));
alter table public.complaints add column if not exists email_to text;
alter table public.complaints add column if not exists email_intended_to text;
alter table public.complaints add column if not exists email_sent_at timestamptz;
alter table public.complaints add column if not exists email_message_id text;
alter table public.complaints add column if not exists email_test_mode boolean;
alter table public.complaints add column if not exists email_error text;
alter table public.complaints add column if not exists email_attempts integer not null default 0;
alter table public.complaints add column if not exists email_next_attempt_at timestamptz;
create index if not exists idx_complaints_email_queue on public.complaints (email_status, updated_at)
  where email_status in ('queued', 'sending');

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
    new.duplicate_of := null;
    new.duplicate_of_code := null;
    new.duplicate_distance_m := null;
    new.email_status := 'none';
    new.email_to := null;
    new.email_intended_to := null;
    new.email_sent_at := null;
    new.email_message_id := null;
    new.email_test_mode := null;
    new.email_error := null;
    new.email_attempts := 0;
    new.email_next_attempt_at := null;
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
  new.duplicate_of := old.duplicate_of;
  new.duplicate_of_code := old.duplicate_of_code;
  new.duplicate_distance_m := old.duplicate_distance_m;
  new.email_status := old.email_status;
  new.email_to := old.email_to;
  new.email_intended_to := old.email_intended_to;
  new.email_sent_at := old.email_sent_at;
  new.email_message_id := old.email_message_id;
  new.email_test_mode := old.email_test_mode;
  new.email_error := old.email_error;
  new.email_attempts := old.email_attempts;
  new.email_next_attempt_at := old.email_next_attempt_at;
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

  -- Auto e-mail: approving a draft queues it (flagged drafts are only sent
  -- after this approval); taking the approval back (editing an approved
  -- draft) or filing it yourself removes it from the queue. Edits to a clean,
  -- auto-queued draft stay queued and are sent with the edits.
  -- Duplicates are never e-mailed.
  if new.draft_status = 'approved' and old.draft_status is distinct from 'approved'
     and old.email_status in ('none', 'failed', 'skipped') and old.duplicate_of is null then
    new.email_status := 'queued';
    new.email_attempts := 0;
    new.email_error := null;
    new.email_next_attempt_at := null;
  elsif old.email_status = 'queued' and (
          new.draft_status = 'filed'
          or (old.draft_status = 'approved' and new.draft_status = 'draft')
        ) then
    new.email_status := 'none';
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
      or (
        -- AI artifacts (results/<complaint_id>/...) and admin progress photos (progress/<complaint_id>/...):
        -- only the complaint owner may read them.
        (storage.foldername(name))[1] in ('results', 'progress')
        and exists (
          select 1 from public.complaints c
          where c.id::text = (storage.foldername(name))[2]
            and c.user_id = auth.uid()
        )
      )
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

-- Brute-force protection: per-account failed-login counter + temporary lock.
alter table public.admins add column if not exists failed_attempts integer not null default 0;
alter table public.admins add column if not exists locked_until timestamptz;

-- Sessions: login returns a random token; only its SHA-256 hash is stored.
-- Every other admin RPC takes the token, so the password is sent only once.
create table if not exists public.admin_sessions (
  token_hash text primary key,
  admin_id uuid not null references public.admins(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
alter table public.admin_sessions enable row level security;
revoke all on public.admin_sessions from anon, authenticated;

-- Old password-per-call signatures (replaced by token-based ones below).
drop function if exists public.admin_check_actor(text, text);
drop function if exists public.admin_create_admin(text, text, text, text);
drop function if exists public.admin_list_admins(text, text);
drop function if exists public.admin_list_users(text, text, uuid);
drop function if exists public.admin_list_complaints(text, text, uuid, text);
drop function if exists public.admin_set_status(text, text, text, text, text);
drop function if exists public.admin_authenticate(text, text);

-- Resolves a session token to its admin id. Raises if missing/expired.
-- Tokens are 256-bit random values, so guessing them is not feasible.
create or replace function public.admin_check_actor(p_token text)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin uuid;
begin
  select s.admin_id into v_admin
  from public.admin_sessions s
  where s.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and s.expires_at > now();
  if v_admin is null then
    raise exception 'Admin session expired or invalid. Please sign in again.';
  end if;
  return v_admin;
end;
$$;

-- Login. Never raises (so the failed-attempt counter is committed); returns
-- either a session token or an error message.
-- 5 wrong passwords lock the account for 15 minutes.
create or replace function public.admin_authenticate(p_username text, p_password text)
returns table (admin_id uuid, admin_name text, session_token text, expires_at timestamptz, error text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  a public.admins%rowtype;
  v_token text;
  v_expires timestamptz := now() + interval '8 hours';
begin
  select * into a from public.admins where lower(username) = lower(trim(coalesce(p_username, '')));

  if not found then
    -- Spend the same bcrypt time as a real check so usernames can't be probed by timing.
    perform crypt(coalesce(p_password, ''), gen_salt('bf'));
    return query select null::uuid, null::text, null::text, null::timestamptz, 'Invalid username or password.'::text;
    return;
  end if;

  if a.locked_until is not null and a.locked_until > now() then
    return query select null::uuid, null::text, null::text, null::timestamptz,
      'Too many failed attempts. Try again after ' || to_char(a.locked_until at time zone 'Asia/Kolkata', 'HH24:MI') || ' IST.';
    return;
  end if;

  if a.password_hash <> crypt(coalesce(p_password, ''), a.password_hash) then
    update public.admins
    set failed_attempts = failed_attempts + 1,
        locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else locked_until end
    where id = a.id;
    return query select null::uuid, null::text, null::text, null::timestamptz, 'Invalid username or password.'::text;
    return;
  end if;

  update public.admins set failed_attempts = 0, locked_until = null where id = a.id;
  delete from public.admin_sessions where admin_sessions.expires_at <= now();
  v_token := encode(gen_random_bytes(32), 'hex');
  insert into public.admin_sessions (token_hash, admin_id, expires_at)
  values (encode(digest(v_token, 'sha256'), 'hex'), a.id, v_expires);

  return query select a.id, a.username, v_token, v_expires, null::text;
end;
$$;

create or replace function public.admin_logout(p_token text)
returns void
language sql
security definer
set search_path = public, extensions
as $$
  delete from public.admin_sessions
  where token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex');
$$;

-- Who am I (used by the portal on reload and by serve_frontend.py before signing photo URLs).
create or replace function public.admin_whoami(p_token text)
returns table (admin_id uuid, admin_name text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin uuid := public.admin_check_actor(p_token);
begin
  return query select a.id, a.username from public.admins a where a.id = v_admin;
end;
$$;

-- Add a new admin (only an already-signed-in admin can do this).
create or replace function public.admin_create_admin(p_token text, p_new_username text, p_new_password text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_token);
  if p_new_username is null or length(trim(p_new_username)) < 3 then
    raise exception 'Username must be at least 3 characters';
  end if;
  if p_new_password is null or length(p_new_password) < 10 then
    raise exception 'Password must be at least 10 characters';
  end if;
  insert into public.admins (username, password_hash)
  values (lower(trim(p_new_username)), crypt(p_new_password, gen_salt('bf')))
  on conflict (username) do nothing;
  return found;
end;
$$;

create or replace function public.admin_list_admins(p_token text)
returns table (admin_id uuid, admin_name text, admin_created_at timestamptz)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_token);
  return query
  select a.id, a.username, a.created_at from public.admins a order by a.created_at;
end;
$$;

-- Every citizen account (read straight from auth.users by the function owner).
create or replace function public.admin_list_users(p_token text, p_user_id uuid default null)
returns table (
  user_id uuid, user_email text, signed_up_at timestamptz, last_signed_in timestamptz,
  complaint_count bigint, open_complaints bigint, resolved_complaints bigint
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_token);
  return query
  select u.id, u.email::text, u.created_at, u.last_sign_in_at,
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
  p_token text, p_user_id uuid default null, p_search text default null
)
returns setof public.complaints
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_token);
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
  p_token text, p_code text, p_new_status text, p_authority_note text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin_id uuid;
  v_admin_name text;
begin
  v_admin_id := public.admin_check_actor(p_token);
  select username into v_admin_name from public.admins where id = v_admin_id;
  perform set_config('app.admin_actor', coalesce(v_admin_name, 'admin'), true);

  if p_new_status not in ('ongoing', 'awaiting_ack', 'reopened', 'resolved', 'closed_unverified') then
    raise exception 'Invalid status %', p_new_status;
  end if;
  update public.complaints
  set status = p_new_status,
      authority_note = coalesce(p_authority_note, authority_note)
  where code = p_code;
  if not found then
    return false;
  end if;
  -- Duplicates follow their original (e.g. resolving the original resolves every linked report).
  update public.complaints d
  set status = p_new_status,
      authority_note = coalesce(p_authority_note, 'Updated together with ' || p_code || '.')
  where d.duplicate_of = (select o.id from public.complaints o where o.code = p_code);
  return true;
end;
$$;

-- 5. Complaint Activity Timeline & Immutable Audit Log
create table if not exists public.complaint_events (
  id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null references public.complaints(id) on delete cascade,
  event_type text not null,
  actor_type text not null check (actor_type in ('citizen', 'admin', 'worker', 'system')),
  actor_label text not null default 'System',
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_complaint_events_complaint_time
  on public.complaint_events (complaint_id, created_at asc);

alter table public.complaint_events enable row level security;
revoke all on public.complaint_events from anon, authenticated;

-- Prevent unauthorized modification or deletion of audit logs.
-- (Allows ON DELETE CASCADE only when the parent complaint itself is being deleted.)
create or replace function public.prevent_complaint_event_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'complaint_events audit log is append-only and cannot be modified';
  end if;
  if tg_op = 'DELETE' then
    if exists (select 1 from public.complaints where id = old.complaint_id) then
      raise exception 'complaint_events audit log entries cannot be deleted';
    end if;
    return old;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_complaint_events_immutable on public.complaint_events;
create trigger trg_complaint_events_immutable
before update or delete on public.complaint_events
for each row execute function public.prevent_complaint_event_mutation();

-- Automatic server-side audit logging for every complaint lifecycle transition.
create or replace function public.log_complaint_audit_events()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin_actor text := nullif(current_setting('app.admin_actor', true), '');
  v_actor_type text;
  v_actor_label text;
  v_photo_count integer;
begin
  if tg_op = 'INSERT' then
    v_photo_count := case
      when jsonb_typeof(coalesce(new.photo_paths, '[]'::jsonb)) = 'array'
           and jsonb_array_length(coalesce(new.photo_paths, '[]'::jsonb)) > 0
        then jsonb_array_length(new.photo_paths)
      when new.photo_path is not null then 1
      else 0
    end;
    insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
    values (
      new.id,
      'complaint_submitted',
      'citizen',
      'Citizen',
      jsonb_build_object(
        'code', new.code,
        'photo_count', v_photo_count,
        'location_source', coalesce(new.location->>'source', 'unknown'),
        'lat', new.lat,
        'lon', new.lon
      )
    );
    return new;
  end if;

  -- AI processing transitions
  if new.processing_status is distinct from old.processing_status then
    if new.processing_status = 'processing' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'ai_processing_started',
        'worker',
        'AI Worker',
        jsonb_build_object('attempt', new.processing_attempts)
      );
    elsif new.processing_status = 'completed' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'ai_processing_completed',
        'worker',
        'AI Worker',
        jsonb_build_object(
          'garbage_detected', new.garbage_detected,
          'reportable_garbage', new.reportable_garbage,
          'priority', new.priority,
          'pile_count', coalesce((new.ai_result->>'pile_count')::int, 0),
          'needs_review', new.needs_review
        )
      );
    elsif new.processing_status = 'failed' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'ai_processing_failed',
        'worker',
        'AI Worker',
        jsonb_build_object('error', coalesce(new.processing_error, 'Unknown error'), 'attempt', new.processing_attempts)
      );
    elsif new.processing_status = 'pending' and old.processing_status = 'processing' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'ai_processing_requeued',
        'worker',
        'AI Worker',
        jsonb_build_object('attempt', new.processing_attempts)
      );
    end if;
  end if;

  -- Duplicate detection
  if new.duplicate_of is distinct from old.duplicate_of and new.duplicate_of is not null then
    insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
    values (
      new.id,
      'duplicate_linked',
      'worker',
      'AI Worker',
      jsonb_build_object(
        'duplicate_of_code', new.duplicate_of_code,
        'distance_m', new.duplicate_distance_m
      )
    );
  end if;

  -- Draft & filing updates
  if new.draft_status is distinct from old.draft_status then
    if new.draft_status = 'draft' and old.draft_status = 'none' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'draft_generated',
        'worker',
        'AI Worker',
        jsonb_build_object(
          'ward', new.ward,
          'needs_review', coalesce((new.complaint_draft->>'needs_review')::boolean, false)
        )
      );
    elsif new.draft_status = 'approved' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'draft_approved',
        'citizen',
        'Citizen',
        jsonb_build_object('ward', new.ward)
      );
    elsif new.draft_status = 'draft' and old.draft_status = 'approved' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'draft_edited',
        'citizen',
        'Citizen',
        jsonb_build_object('note', 'Draft edited after approval; returned to draft.')
      );
    elsif new.draft_status = 'filed' then
      v_actor_type := case
        when coalesce(new.complaint_draft->'filing'->>'channel', '') = 'auto-email' then 'worker'
        else 'citizen'
      end;
      v_actor_label := case when v_actor_type = 'worker' then 'AI Worker' else 'Citizen' end;
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'complaint_filed',
        v_actor_type,
        v_actor_label,
        jsonb_build_object(
          'channel', coalesce(new.complaint_draft->'filing'->>'channel', 'manual'),
          'reference', new.complaint_draft->'filing'->>'reference',
          'to', new.complaint_draft->'filing'->>'to'
        )
      );
    end if;
  end if;

  -- Authority e-mail events
  if new.email_status is distinct from old.email_status then
    if new.email_status = 'queued' then
      v_actor_type := case when current_user in ('anon', 'authenticated') then 'citizen' else 'worker' end;
      v_actor_label := case when v_actor_type = 'citizen' then 'Citizen' else 'AI Worker' end;
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'email_queued',
        v_actor_type,
        v_actor_label,
        jsonb_build_object('attempt', new.email_attempts)
      );
    elsif new.email_status = 'sent' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'email_sent',
        'worker',
        'AI Worker',
        jsonb_build_object(
          'to', new.email_to,
          'intended_to', new.email_intended_to,
          'test_mode', coalesce(new.email_test_mode, false),
          'message_id', new.email_message_id
        )
      );
    elsif new.email_status = 'failed' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'email_failed',
        'worker',
        'AI Worker',
        jsonb_build_object('error', new.email_error, 'attempts', new.email_attempts)
      );
    elsif new.email_status = 'skipped' then
      insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
      values (
        new.id,
        'email_skipped',
        'worker',
        'AI Worker',
        jsonb_build_object('reason', new.email_error)
      );
    end if;
  end if;

  -- Citizen cleanup acknowledgement
  if new.acknowledgment is distinct from old.acknowledgment and new.acknowledgment is not null then
    insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
    values (
      new.id,
      'citizen_acknowledged',
      'citizen',
      'Citizen',
      jsonb_build_object(
        'cleaned', coalesce((new.acknowledgment->>'cleaned')::boolean, false),
        'note', new.acknowledgment->>'note'
      )
    );
  end if;

  -- Status change (admin vs citizen/system)
  if new.status is distinct from old.status then
    if v_admin_actor is not null then
      v_actor_type := 'admin';
      v_actor_label := v_admin_actor;
    elsif current_user in ('anon', 'authenticated') then
      v_actor_type := 'citizen';
      v_actor_label := 'Citizen';
    else
      v_actor_type := 'system';
      v_actor_label := 'System';
    end if;
    insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
    values (
      new.id,
      case when v_actor_type = 'admin' then 'admin_status_changed' else 'status_changed' end,
      v_actor_type,
      v_actor_label,
      jsonb_build_object(
        'from_status', old.status,
        'to_status', new.status,
        'authority_note', new.authority_note
      )
    );
  end if;

  return new;
end;
$$;

drop trigger if exists trg_complaints_audit_log on public.complaints;
create trigger trg_complaints_audit_log
after insert or update on public.complaints
for each row execute function public.log_complaint_audit_events();

-- Backfill an initial submission event for pre-existing complaints with no history yet.
insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details, created_at)
select
  c.id,
  'complaint_submitted',
  'citizen',
  'Citizen',
  jsonb_build_object('code', c.code, 'location_source', coalesce(c.location->>'source', 'unknown')),
  c.created_at
from public.complaints c
where not exists (select 1 from public.complaint_events e where e.complaint_id = c.id);

-- Admin RPC: explicitly record an administrator acknowledgement / note on a complaint.
create or replace function public.admin_acknowledge_complaint(
  p_token text, p_code text, p_note text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin_id uuid;
  v_admin_name text;
  v_complaint_id uuid;
  v_clean_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  v_admin_id := public.admin_check_actor(p_token);
  select username into v_admin_name from public.admins where id = v_admin_id;
  select id into v_complaint_id from public.complaints where code = p_code;
  if v_complaint_id is null then
    return false;
  end if;

  if v_clean_note is not null then
    update public.complaints
    set authority_note = v_clean_note
    where id = v_complaint_id;
  end if;

  insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
  values (
    v_complaint_id,
    'admin_acknowledged',
    'admin',
    coalesce(v_admin_name, 'admin'),
    jsonb_build_object('code', p_code, 'note', coalesce(v_clean_note, 'Reviewed and acknowledged by administrator.'))
  );
  return true;
end;
$$;

-- Admin RPC: fetch complete chronological activity timeline for a complaint.
create or replace function public.admin_list_complaint_events(p_token text, p_complaint_id uuid)
returns table (
  event_id uuid,
  complaint_id uuid,
  event_type text,
  actor_type text,
  actor_label text,
  details jsonb,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.admin_check_actor(p_token);
  return query
  select e.id, e.complaint_id, e.event_type, e.actor_type, e.actor_label, e.details, e.created_at
  from public.complaint_events e
  where e.complaint_id = p_complaint_id
  order by e.created_at asc, e.id asc;
end;
$$;

-- Admin RPC: permanently delete a spam/invalid complaint and return its storage paths for cleanup.
create or replace function public.admin_delete_complaint(p_token text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public.complaints%rowtype;
  v_paths jsonb := '[]'::jsonb;
begin
  perform public.admin_check_actor(p_token);
  select * into v_row from public.complaints where code = p_code;
  if not found then
    return jsonb_build_object('deleted', false, 'storage_paths', '[]'::jsonb);
  end if;

  -- Collect photo & AI artifact paths so the server can clean up private storage too.
  if jsonb_typeof(coalesce(v_row.photo_paths, '[]'::jsonb)) = 'array' then
    v_paths := v_paths || v_row.photo_paths;
  end if;
  if v_row.photo_path is not null then
    v_paths := v_paths || jsonb_build_array(v_row.photo_path);
  end if;
  if v_row.ai_result is not null then
    if v_row.ai_result ? 'overlay_remote_path' and v_row.ai_result->>'overlay_remote_path' is not null then
      v_paths := v_paths || jsonb_build_array(v_row.ai_result->>'overlay_remote_path');
    end if;
    if jsonb_typeof(coalesce(v_row.ai_result->'photos', '[]'::jsonb)) = 'array' then
      v_paths := v_paths || coalesce(
        (select jsonb_agg(p->>'overlay_remote_path')
         from jsonb_array_elements(v_row.ai_result->'photos') p
         where p->>'overlay_remote_path' is not null),
        '[]'::jsonb
      );
    end if;
    if jsonb_typeof(coalesce(v_row.ai_result->'detections', '[]'::jsonb)) = 'array' then
      v_paths := v_paths || coalesce(
        (select jsonb_agg(d->>'mask_remote_path')
         from jsonb_array_elements(v_row.ai_result->'detections') d
         where d->>'mask_remote_path' is not null),
        '[]'::jsonb
      );
    end if;
  end if;

  delete from public.complaints where id = v_row.id;

  return jsonb_build_object(
    'deleted', true,
    'code', v_row.code,
    'storage_paths', coalesce(
      (select jsonb_agg(distinct elem) from jsonb_array_elements_text(v_paths) elem where elem is not null and elem <> ''),
      '[]'::jsonb
    )
  );
end;
$$;

-- Functions are executable by PUBLIC by default: revoke, then grant only the
-- portal's entry points. admin_check_actor stays internal.
revoke execute on function public.admin_check_actor(text) from public, anon, authenticated;
revoke execute on function public.admin_authenticate(text, text) from public;
revoke execute on function public.admin_logout(text) from public;
revoke execute on function public.admin_whoami(text) from public;
revoke execute on function public.admin_create_admin(text, text, text) from public;
revoke execute on function public.admin_list_admins(text) from public;
revoke execute on function public.admin_list_users(text, uuid) from public;
revoke execute on function public.admin_list_complaints(text, uuid, text) from public;
revoke execute on function public.admin_set_status(text, text, text, text) from public;
revoke execute on function public.admin_acknowledge_complaint(text, text, text) from public;
revoke execute on function public.admin_list_complaint_events(text, uuid) from public;
revoke execute on function public.admin_delete_complaint(text, text) from public;
grant execute on function public.admin_authenticate(text, text) to anon, authenticated;
grant execute on function public.admin_logout(text) to anon, authenticated;
grant execute on function public.admin_whoami(text) to anon, authenticated;
grant execute on function public.admin_create_admin(text, text, text) to anon, authenticated;
grant execute on function public.admin_list_admins(text) to anon, authenticated;
grant execute on function public.admin_list_users(text, uuid) to anon, authenticated;
grant execute on function public.admin_list_complaints(text, uuid, text) to anon, authenticated;
grant execute on function public.admin_set_status(text, text, text, text) to anon, authenticated;
grant execute on function public.admin_acknowledge_complaint(text, text, text) to anon, authenticated;
grant execute on function public.admin_list_complaint_events(text, uuid) to anon, authenticated;
grant execute on function public.admin_delete_complaint(text, text) to anon, authenticated;

-- ============================================================================
-- 6. Citizen Features: Tracking Timeline, Notifications, Follow-up Evidence,
--    Cleanup Verification History, and Privacy-Safe Nearby Complaints Map
-- ============================================================================

-- 6a. Citizen-safe complaint progress timeline (never exposes internal admin notes or admin usernames)
create or replace function public.citizen_list_complaint_events(p_complaint_id uuid)
returns table (
  event_id uuid,
  complaint_id uuid,
  event_type text,
  actor_type text,
  actor_label text,
  details jsonb,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if not exists (
    select 1 from public.complaints c
    where c.id = p_complaint_id and c.user_id = auth.uid()
  ) then
    raise exception 'Complaint not found or access denied';
  end if;

  return query
  select
    e.id,
    e.complaint_id,
    e.event_type,
    e.actor_type,
    case
      when e.actor_type = 'admin' then 'Municipal Control Room'
      when e.actor_type = 'worker' then 'CleanStreet AI'
      when e.actor_type = 'citizen' then 'You'
      else 'CleanStreet'
    end as actor_label,
    -- Strip internal admin notes & raw error stack traces before returning to citizen
    (coalesce(e.details, '{}'::jsonb) - 'authority_note' - 'note' - 'error' - 'intended_to')
      || case
           when e.event_type in ('citizen_acknowledged', 'citizen_followup') and e.details ? 'note'
             then jsonb_build_object('note', e.details->>'note')
           when e.event_type = 'citizen_followup' and e.details ? 'message'
             then jsonb_build_object('message', e.details->>'message')
           else '{}'::jsonb
         end as details,
    e.created_at
  from public.complaint_events e
  where e.complaint_id = p_complaint_id
  order by e.created_at asc, e.id asc;
end;
$$;

-- 6b. Persistent in-app notifications for citizens
create table if not exists public.citizen_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  complaint_id uuid references public.complaints(id) on delete cascade,
  complaint_code text,
  kind text not null default 'status'
    check (kind in ('acknowledgement', 'filing', 'status', 'resolved', 'info_request', 'ai_complete', 'support', 'progress_update')),
  title text not null,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_citizen_notifications_user_time
  on public.citizen_notifications (user_id, created_at desc);

alter table public.citizen_notifications enable row level security;

drop policy if exists "Citizens read own notifications" on public.citizen_notifications;
create policy "Citizens read own notifications"
  on public.citizen_notifications for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Citizens mark own notifications read" on public.citizen_notifications;
create policy "Citizens mark own notifications read"
  on public.citizen_notifications for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Automatically generate persistent citizen notifications from complaint_events
create or replace function public.notify_citizen_on_complaint_event()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_user_id uuid;
  v_code text;
  v_kind text;
  v_title text;
  v_body text;
begin
  select c.user_id, c.code into v_user_id, v_code
  from public.complaints c where c.id = new.complaint_id;
  if v_user_id is null then
    return new;
  end if;

  if new.event_type = 'ai_processing_completed' then
    if coalesce((new.details->>'needs_review')::boolean, false) then
      v_kind := 'info_request';
      v_title := v_code || ': Additional review needed';
      v_body := 'AI finished checking your photo, but some details need your confirmation before filing.';
    else
      v_kind := 'ai_complete';
      v_title := v_code || ': AI analysis complete';
      v_body := 'Your report was analysed and assigned ' || coalesce(new.details->>'priority', 'normal') || ' priority.';
    end if;
  elsif new.event_type = 'admin_acknowledged' then
    v_kind := 'acknowledgement';
    v_title := v_code || ': Acknowledged by authorities';
    v_body := 'Your complaint has been reviewed and acknowledged by the Municipal Control Room.';
  elsif new.event_type = 'complaint_filed' then
    v_kind := 'filing';
    v_title := v_code || ': Complaint filed';
    v_body := 'Your complaint was filed via ' || coalesce(new.details->>'channel', 'official channel') || '.';
  elsif new.event_type = 'email_sent' then
    v_kind := 'filing';
    v_title := v_code || ': Sent to ward office';
    v_body := case
      when coalesce((new.details->>'test_mode')::boolean, false)
        then 'A test e-mail copy of your complaint draft was sent.'
      else 'Your complaint letter and photos were e-mailed to the ward office.'
    end;
  elsif new.event_type = 'admin_progress_update' then
    v_kind := case
      when new.details->>'standard_status' = 'resolved' then 'resolved'
      when new.details->>'update_type' = 'standard' then 'status'
      else 'progress_update'
    end;
    v_title := v_code || ': ' || coalesce(
      nullif(trim(coalesce(new.details->>'title', '')), ''),
      'Progress update from authorities'
    );
    v_body := left(
      coalesce(
        nullif(trim(coalesce(new.details->>'description', '')), ''),
        'Authorities published a new progress update on your complaint.'
      ),
      280
    );
  elsif new.event_type in ('admin_status_changed', 'status_changed') and new.actor_type <> 'citizen' then
    if new.details->>'to_status' = 'resolved' then
      v_kind := 'resolved';
      v_title := v_code || ': Marked as resolved';
      v_body := 'This complaint has been marked resolved. Please verify if the area is clean.';
    elsif new.details->>'to_status' = 'awaiting_ack' then
      v_kind := 'info_request';
      v_title := v_code || ': Please verify cleanup';
      v_body := 'Authorities marked this spot cleared. Confirm whether the garbage is actually gone.';
    else
      v_kind := 'status';
      v_title := v_code || ': Status updated';
      v_body := 'Status changed to ' || coalesce(new.details->>'to_status', 'updated') || '.';
    end if;
  else
    return new;
  end if;

  insert into public.citizen_notifications (user_id, complaint_id, complaint_code, kind, title, body)
  values (v_user_id, new.complaint_id, v_code, v_kind, v_title, v_body);
  return new;
end;
$$;

drop trigger if exists trg_complaint_events_notify on public.complaint_events;
create trigger trg_complaint_events_notify
after insert on public.complaint_events
for each row execute function public.notify_citizen_on_complaint_event();

-- 6c. Follow-up Evidence (append-only photos & messages without overwriting original complaint)
create table if not exists public.complaint_followups (
  id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null references public.complaints(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  message text not null default '',
  photo_paths jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_complaint_followups_complaint_time
  on public.complaint_followups (complaint_id, created_at asc);

alter table public.complaint_followups enable row level security;

drop policy if exists "Citizens read own complaint followups" on public.complaint_followups;
create policy "Citizens read own complaint followups"
  on public.complaint_followups for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Citizens add followups to own complaints" on public.complaint_followups;
create policy "Citizens add followups to own complaints"
  on public.complaint_followups for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.complaints c
      where c.id = complaint_id and c.user_id = auth.uid()
    )
  );

create or replace function public.guard_and_log_followup()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  p text;
  v_photo_count integer := 0;
begin
  if jsonb_typeof(coalesce(new.photo_paths, '[]'::jsonb)) <> 'array' then
    raise exception 'photo_paths must be an array';
  end if;
  for p in select jsonb_array_elements_text(coalesce(new.photo_paths, '[]'::jsonb)) loop
    if split_part(p, '/', 1) <> new.user_id::text or position('..' in p) > 0 then
      raise exception 'Follow-up photos must be inside your own folder';
    end if;
    v_photo_count := v_photo_count + 1;
  end loop;
  if length(trim(coalesce(new.message, ''))) = 0 and v_photo_count = 0 then
    raise exception 'Follow-up must include a message or at least one photo';
  end if;

  insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
  values (
    new.complaint_id,
    'citizen_followup',
    'citizen',
    'Citizen',
    jsonb_build_object(
      'message', left(trim(coalesce(new.message, '')), 240),
      'photo_count', v_photo_count
    )
  );
  return new;
end;
$$;

drop trigger if exists trg_complaint_followups_log on public.complaint_followups;
create trigger trg_complaint_followups_log
after insert on public.complaint_followups
for each row execute function public.guard_and_log_followup();

-- 6d. Cleanup Verification History (preserves every confirmation/reopen + optional after-cleanup photos)
create table if not exists public.complaint_verifications (
  id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null references public.complaints(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  cleaned boolean not null,
  note text not null default '',
  photo_paths jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_complaint_verifications_complaint_time
  on public.complaint_verifications (complaint_id, created_at desc);

alter table public.complaint_verifications enable row level security;

drop policy if exists "Citizens read own complaint verifications" on public.complaint_verifications;
create policy "Citizens read own complaint verifications"
  on public.complaint_verifications for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Citizens insert verifications on own complaints" on public.complaint_verifications;
create policy "Citizens insert verifications on own complaints"
  on public.complaint_verifications for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.complaints c
      where c.id = complaint_id and c.user_id = auth.uid()
    )
  );

create or replace function public.guard_verification_photos()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  p text;
begin
  if jsonb_typeof(coalesce(new.photo_paths, '[]'::jsonb)) <> 'array' then
    raise exception 'photo_paths must be an array';
  end if;
  for p in select jsonb_array_elements_text(coalesce(new.photo_paths, '[]'::jsonb)) loop
    if split_part(p, '/', 1) <> new.user_id::text or position('..' in p) > 0 then
      raise exception 'Verification photos must be inside your own folder';
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists trg_complaint_verifications_guard on public.complaint_verifications;
create trigger trg_complaint_verifications_guard
before insert on public.complaint_verifications
for each row execute function public.guard_verification_photos();

-- 6e. Nearby Complaints & Citizen Support (privacy-safe: never exposes citizen identity or private photos)
create table if not exists public.complaint_supports (
  complaint_id uuid not null references public.complaints(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (complaint_id, user_id)
);

alter table public.complaint_supports enable row level security;

drop policy if exists "Citizens manage own supports" on public.complaint_supports;
create policy "Citizens manage own supports"
  on public.complaint_supports for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create or replace function public.list_nearby_complaints(
  p_lat double precision default null,
  p_lon double precision default null,
  p_radius_km double precision default 25.0
)
returns table (
  complaint_id uuid,
  code text,
  ward text,
  address text,
  lat double precision,
  lon double precision,
  priority text,
  status text,
  created_at timestamptz,
  support_count bigint,
  supported_by_me boolean,
  is_mine boolean
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  return query
  select
    c.id as complaint_id,
    c.code,
    c.ward,
    c.address,
    c.lat,
    c.lon,
    c.priority,
    c.status,
    c.created_at,
    (select count(*) from public.complaint_supports s where s.complaint_id = c.id) as support_count,
    exists (
      select 1 from public.complaint_supports s
      where s.complaint_id = c.id and s.user_id = auth.uid()
    ) as supported_by_me,
    (c.user_id = auth.uid()) as is_mine
  from public.complaints c
  where c.duplicate_of is null
    and c.lat is not null and c.lon is not null
    and (
      p_lat is null or p_lon is null
      or (
        abs(c.lat - p_lat) <= (p_radius_km / 111.0)
        and abs(c.lon - p_lon) <= (p_radius_km / (111.0 * greatest(cos(radians(p_lat)), 0.1)))
      )
    )
  order by c.created_at desc
  limit 200;
end;
$$;

create or replace function public.toggle_complaint_support(p_complaint_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_code text;
  v_supported boolean;
  v_count bigint;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select c.user_id, c.code into v_owner, v_code
  from public.complaints c where c.id = p_complaint_id;
  if v_owner is null then
    raise exception 'Complaint not found';
  end if;

  if exists (
    select 1 from public.complaint_supports s
    where s.complaint_id = p_complaint_id and s.user_id = v_uid
  ) then
    delete from public.complaint_supports
    where complaint_id = p_complaint_id and user_id = v_uid;
    v_supported := false;
  else
    insert into public.complaint_supports (complaint_id, user_id)
    values (p_complaint_id, v_uid);
    v_supported := true;
    if v_owner <> v_uid then
      insert into public.citizen_notifications (user_id, complaint_id, complaint_code, kind, title, body)
      values (
        v_owner,
        p_complaint_id,
        v_code,
        'support',
        v_code || ': Supported by a nearby citizen',
        'Another citizen confirmed and supported your roadside garbage report.'
      );
    end if;
  end if;

  select count(*) into v_count
  from public.complaint_supports s where s.complaint_id = p_complaint_id;

  return jsonb_build_object('supported', v_supported, 'support_count', v_count);
end;
$$;

revoke execute on function public.citizen_list_complaint_events(uuid) from public;
revoke execute on function public.list_nearby_complaints(double precision, double precision, double precision) from public;
revoke execute on function public.toggle_complaint_support(uuid) from public;
grant execute on function public.citizen_list_complaint_events(uuid) to authenticated;
grant execute on function public.list_nearby_complaints(double precision, double precision, double precision) to authenticated;
grant execute on function public.toggle_complaint_support(uuid) to authenticated;

-- 7. Complaint Progress Tracking & Custom Admin Updates
--    Dedicated append-only progress history (separate from admin acknowledgements
--    and citizen cleanup verification). Supports both predefined standard status
--    transitions and freeform custom admin updates with optional photo evidence.

-- Idempotent update to citizen_notifications kind constraint for existing DBs
alter table public.citizen_notifications drop constraint if exists citizen_notifications_kind_check;
alter table public.citizen_notifications add constraint citizen_notifications_kind_check
  check (kind in ('acknowledgement', 'filing', 'status', 'resolved', 'info_request', 'ai_complete', 'support', 'progress_update'));

-- Track granular 8-stage progress on complaints without breaking existing status values
alter table public.complaints add column if not exists progress_stage text default 'submitted';
alter table public.complaints drop constraint if exists complaints_progress_stage_check;
alter table public.complaints add constraint complaints_progress_stage_check
  check (
    progress_stage is null or progress_stage in (
      'submitted',
      'under_review',
      'acknowledged',
      'forwarded_to_department',
      'action_initiated',
      'cleanup_in_progress',
      'resolved',
      'reopened'
    )
  );

create table if not exists public.complaint_progress_updates (
  id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null references public.complaints(id) on delete cascade,
  admin_id uuid not null references public.admins(id) on delete restrict,
  admin_username text not null,
  update_type text not null check (update_type in ('standard', 'custom')),
  standard_status text check (
    standard_status is null or standard_status in (
      'submitted',
      'under_review',
      'acknowledged',
      'forwarded_to_department',
      'action_initiated',
      'cleanup_in_progress',
      'resolved',
      'reopened'
    )
  ),
  custom_title text,
  description text not null,
  photo_paths jsonb not null default '[]'::jsonb,
  is_published boolean not null default true,
  idempotency_key text,
  created_at timestamptz not null default now()
);

create index if not exists idx_progress_updates_complaint_time
  on public.complaint_progress_updates (complaint_id, created_at asc);

create unique index if not exists idx_progress_updates_idempotency
  on public.complaint_progress_updates (complaint_id, idempotency_key)
  where idempotency_key is not null;

alter table public.complaint_progress_updates enable row level security;
revoke insert, update, delete on public.complaint_progress_updates from anon, authenticated;

drop policy if exists "Citizens read published progress updates on own complaints" on public.complaint_progress_updates;
create policy "Citizens read published progress updates on own complaints"
  on public.complaint_progress_updates for select
  to authenticated
  using (
    is_published = true
    and exists (
      select 1 from public.complaints c
      where c.id = complaint_id and c.user_id = auth.uid()
    )
  );

-- Immutability guard: prevent unauthorized updates or deletes of published progress records
-- (still allows ON DELETE CASCADE when an admin deletes the parent complaint).
create or replace function public.prevent_progress_update_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and not exists (
    select 1 from public.complaints c where c.id = old.complaint_id
  ) then
    return old;
  end if;
  raise exception 'Published progress updates are immutable and cannot be modified or deleted';
end;
$$;

drop trigger if exists trg_progress_updates_immutable on public.complaint_progress_updates;
create trigger trg_progress_updates_immutable
before update or delete on public.complaint_progress_updates
for each row execute function public.prevent_progress_update_mutation();

-- Admin RPC: publish a standard status update or a custom progress update
create or replace function public.admin_publish_progress_update(
  p_token text,
  p_complaint_id uuid,
  p_update_type text,
  p_standard_status text default null,
  p_custom_title text default null,
  p_description text default '',
  p_photo_paths jsonb default '[]'::jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin_id uuid;
  v_admin_user text;
  v_prev_status text;
  v_next_status text;
  v_stage text;
  v_title text;
  v_desc text;
  v_idem text;
  v_existing public.complaint_progress_updates%rowtype;
  v_created public.complaint_progress_updates%rowtype;
  v_photo text;
  v_photo_count integer := 0;
  v_stage_label text;
begin
  -- Authenticate admin server-side; never trust a client-supplied admin_id
  select a.id, a.username into v_admin_id, v_admin_user
  from public.admin_sessions s
  join public.admins a on a.id = s.admin_id
  where s.token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and s.expires_at > now();

  if v_admin_id is null then
    raise exception 'Invalid or expired admin session';
  end if;

  if p_update_type not in ('standard', 'custom') then
    raise exception 'Invalid update_type: %', p_update_type;
  end if;

  select c.status into v_prev_status
  from public.complaints c where c.id = p_complaint_id;
  if v_prev_status is null then
    raise exception 'Complaint not found';
  end if;

  -- Idempotency check to prevent duplicate submissions from double-clicks
  v_idem := nullif(trim(coalesce(p_idempotency_key, '')), '');
  if v_idem is not null then
    select * into v_existing
    from public.complaint_progress_updates
    where complaint_id = p_complaint_id and idempotency_key = v_idem;
    if v_existing.id is not null then
      return to_jsonb(v_existing);
    end if;
  end if;

  v_stage := nullif(trim(coalesce(p_standard_status, '')), '');
  if v_stage is not null and v_stage not in (
    'submitted', 'under_review', 'acknowledged', 'forwarded_to_department',
    'action_initiated', 'cleanup_in_progress', 'resolved', 'reopened'
  ) then
    raise exception 'Invalid standard_status: %', v_stage;
  end if;

  if p_update_type = 'standard' and v_stage is null then
    raise exception 'A standard status is required for standard progress updates';
  end if;

  v_stage_label := case v_stage
    when 'submitted' then 'Submitted'
    when 'under_review' then 'Under Review'
    when 'acknowledged' then 'Acknowledged'
    when 'forwarded_to_department' then 'Forwarded to Department'
    when 'action_initiated' then 'Action Initiated'
    when 'cleanup_in_progress' then 'Cleanup in Progress'
    when 'resolved' then 'Resolved'
    when 'reopened' then 'Reopened'
    else null
  end;

  v_title := nullif(trim(coalesce(p_custom_title, '')), '');
  v_desc := trim(coalesce(p_description, ''));

  if p_update_type = 'custom' then
    if v_title is null then
      raise exception 'Custom update title is required';
    end if;
    if length(v_desc) = 0 then
      raise exception 'Custom update description is required';
    end if;
  else
    if length(v_desc) = 0 then
      v_desc := 'Status updated to ' || v_stage_label || '.';
    end if;
  end if;

  if jsonb_typeof(coalesce(p_photo_paths, '[]'::jsonb)) <> 'array' then
    raise exception 'photo_paths must be a JSON array';
  end if;
  for v_photo in select jsonb_array_elements_text(coalesce(p_photo_paths, '[]'::jsonb)) loop
    if position('..' in v_photo) > 0
       or split_part(v_photo, '/', 1) <> 'progress'
       or split_part(v_photo, '/', 2) <> p_complaint_id::text then
      raise exception 'Invalid progress photo path: %', v_photo;
    end if;
    v_photo_count := v_photo_count + 1;
  end loop;
  if v_photo_count > 6 then
    raise exception 'Maximum 6 photos allowed per progress update';
  end if;

  insert into public.complaint_progress_updates (
    complaint_id, admin_id, admin_username, update_type,
    standard_status, custom_title, description, photo_paths,
    is_published, idempotency_key
  )
  values (
    p_complaint_id, v_admin_id, v_admin_user, p_update_type,
    v_stage, v_title, v_desc, coalesce(p_photo_paths, '[]'::jsonb),
    true, v_idem
  )
  returning * into v_created;

  -- Business rule: ONLY standard status updates modify main complaint status.
  -- Custom updates NEVER alter complaints.status.
  if p_update_type = 'standard' then
    v_next_status := case
      when v_stage = 'resolved' then 'resolved'
      when v_stage = 'reopened' then 'reopened'
      else 'ongoing'
    end;

    update public.complaints
    set status = v_next_status,
        progress_stage = v_stage,
        authority_note = left(v_desc, 500)
    where id = p_complaint_id or duplicate_of = p_complaint_id;
  end if;

  -- Record in immutable audit log & trigger persistent citizen notification
  insert into public.complaint_events (complaint_id, event_type, actor_type, actor_label, details)
  values (
    p_complaint_id,
    'admin_progress_update',
    'admin',
    v_admin_user,
    jsonb_build_object(
      'progress_update_id', v_created.id,
      'update_type', p_update_type,
      'standard_status', v_stage,
      'title', coalesce(v_title, v_stage_label, 'Progress update'),
      'description', left(v_desc, 280),
      'photo_count', v_photo_count
    )
  );

  return to_jsonb(v_created);
end;
$$;

-- Admin RPC: list all progress updates for a complaint
create or replace function public.admin_list_progress_updates(
  p_token text,
  p_complaint_id uuid
)
returns table (
  id uuid,
  complaint_id uuid,
  admin_username text,
  update_type text,
  standard_status text,
  custom_title text,
  description text,
  photo_paths jsonb,
  is_published boolean,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public._require_admin_session(p_token);
  return query
  select u.id, u.complaint_id, u.admin_username, u.update_type,
         u.standard_status, u.custom_title, u.description,
         u.photo_paths, u.is_published, u.created_at
  from public.complaint_progress_updates u
  where u.complaint_id = p_complaint_id
  order by u.created_at asc, u.id asc;
end;
$$;

-- Citizen RPC: read published progress updates on own complaint only
create or replace function public.citizen_list_progress_updates(p_complaint_id uuid)
returns table (
  id uuid,
  complaint_id uuid,
  admin_label text,
  update_type text,
  standard_status text,
  custom_title text,
  description text,
  photo_paths jsonb,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if not exists (
    select 1 from public.complaints c
    where c.id = p_complaint_id and c.user_id = auth.uid()
  ) then
    raise exception 'Complaint not found or access denied';
  end if;

  return query
  select u.id, u.complaint_id,
         'Municipal Officer (' || u.admin_username || ')' as admin_label,
         u.update_type, u.standard_status, u.custom_title,
         u.description, u.photo_paths, u.created_at
  from public.complaint_progress_updates u
  where u.complaint_id = p_complaint_id
    and u.is_published = true
  order by u.created_at asc, u.id asc;
end;
$$;

revoke execute on function public.admin_publish_progress_update(text, uuid, text, text, text, text, jsonb, text) from public;
revoke execute on function public.admin_list_progress_updates(text, uuid) from public;
revoke execute on function public.citizen_list_progress_updates(uuid) from public;
grant execute on function public.admin_publish_progress_update(text, uuid, text, text, text, text, jsonb, text) to anon, authenticated;
grant execute on function public.admin_list_progress_updates(text, uuid) to anon, authenticated;
grant execute on function public.citizen_list_progress_updates(uuid) to authenticated;

-- 7b. Table privileges for authenticated citizens (RLS policies still enforce row ownership)
--     and service_role (backend worker / server APIs).
grant select, update on public.citizen_notifications to authenticated;
grant select, insert on public.complaint_followups to authenticated;
grant select, insert on public.complaint_verifications to authenticated;
grant select, insert, delete on public.complaint_supports to authenticated;
grant select on public.complaint_progress_updates to authenticated;

grant select, insert, update, delete on public.citizen_notifications to service_role;
grant select, insert, update, delete on public.complaint_followups to service_role;
grant select, insert, update, delete on public.complaint_verifications to service_role;
grant select, insert, update, delete on public.complaint_supports to service_role;
grant select, insert, update, delete on public.complaint_progress_updates to service_role;
grant select, insert on public.complaint_events to service_role;
