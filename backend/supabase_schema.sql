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
        -- AI artifacts live at results/<complaint id>/...: only the owner may read them.
        (storage.foldername(name))[1] = 'results'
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
  select * into a from public.admins where username = p_username;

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
  values (trim(p_new_username), crypt(p_new_password, gen_salt('bf')))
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
begin
  perform public.admin_check_actor(p_token);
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
grant execute on function public.admin_authenticate(text, text) to anon, authenticated;
grant execute on function public.admin_logout(text) to anon, authenticated;
grant execute on function public.admin_whoami(text) to anon, authenticated;
grant execute on function public.admin_create_admin(text, text, text) to anon, authenticated;
grant execute on function public.admin_list_admins(text) to anon, authenticated;
grant execute on function public.admin_list_users(text, uuid) to anon, authenticated;
grant execute on function public.admin_list_complaints(text, uuid, text) to anon, authenticated;
grant execute on function public.admin_set_status(text, text, text, text) to anon, authenticated;
