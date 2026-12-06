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
