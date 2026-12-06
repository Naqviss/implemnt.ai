-- Keep imported Base44 record IDs stable while moving ownership to Supabase Auth.
create table public.app_records (
  owner_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in (
    'ActionItem', 'CallLog', 'Client', 'CRMIntegration', 'ExecutiveSummaryConfig',
    'GongCall', 'Milestone', 'MilestoneComment', 'MondayConnection',
    'ProjectTemplate', 'RecallCalendar', 'RiskKeyword', 'PortalLink', 'RecallBot'
  )),
  id text not null default gen_random_uuid()::text,
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, kind, id)
);

create index app_records_by_kind on public.app_records (kind, id);
create index app_records_by_owner_date on public.app_records (owner_id, kind, created_at desc);
create index app_records_payload on public.app_records using gin (payload jsonb_path_ops);
create unique index app_records_recall_calendars
  on public.app_records ((payload ->> 'recall_calendar_id')) where kind = 'RecallCalendar';
create unique index app_records_portal_tokens
  on public.app_records ((payload ->> 'token_hash')) where kind = 'PortalLink';

alter table public.app_records enable row level security;
revoke all on public.app_records from public, anon, authenticated;
grant select, insert, update, delete on public.app_records to service_role;

-- Apply patches atomically so simultaneous updates to different fields survive.
create function public.patch_app_record(
  record_owner uuid, record_kind text, record_id text, patch jsonb
) returns setof public.app_records
language sql
set search_path = ''
as $$
  update public.app_records
     set payload = payload || patch, updated_at = now()
   where owner_id = record_owner and kind = record_kind and id = record_id
  returning *;
$$;

revoke all on function public.patch_app_record(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.patch_app_record(uuid, text, text, jsonb) to service_role;

create function public.save_recall_call(
  record_owner uuid, record_id text, call_payload jsonb
) returns setof public.app_records
language sql
set search_path = ''
as $$
  insert into public.app_records as calls (owner_id, kind, id, payload)
  values (record_owner, 'CallLog', record_id, call_payload)
  on conflict (owner_id, kind, id) do update
     set payload = calls.payload || jsonb_build_object(
       'notes', excluded.payload -> 'notes',
       'transcript_text', excluded.payload -> 'transcript_text'
     ), updated_at = now()
   where coalesce(calls.payload ->> 'transcript_text', '') = ''
     and coalesce(excluded.payload ->> 'transcript_text', '') <> ''
  returning *;
$$;

revoke all on function public.save_recall_call(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.save_recall_call(uuid, text, jsonb) to service_role;

create function public.create_client_project(
  record_owner uuid, client_payload jsonb, milestones jsonb
) returns setof public.app_records
language plpgsql
set search_path = ''
as $$
declare
  project public.app_records;
begin
  insert into public.app_records (owner_id, kind, payload)
  values (record_owner, 'Client', client_payload) returning * into project;

  insert into public.app_records (owner_id, kind, payload)
  select record_owner, 'Milestone',
         item || jsonb_build_object('client_id', project.id, 'status', 'not_started')
    from jsonb_array_elements(milestones) as items(item);

  return next project;
  return query
    select * from public.app_records
     where owner_id = record_owner and kind = 'Milestone'
       and payload @> jsonb_build_object('client_id', project.id);
end;
$$;

revoke all on function public.create_client_project(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_client_project(uuid, jsonb, jsonb) to service_role;
