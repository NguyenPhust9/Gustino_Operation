begin;

create table if not exists public.store_operations_logbook (
  branch_id text not null references public.branches(id) on delete cascade,
  business_date date not null,
  shift_no smallint not null check (shift_no in (1, 2)),
  section text not null check (section in ('opening', 'batches', 'handover', 'inventory', 'closing')),
  content jsonb not null default '{}'::jsonb check (jsonb_typeof(content) = 'object' and octet_length(content::text) <= 200000),
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  primary key (branch_id, business_date, shift_no, section)
);

alter table public.store_operations_logbook enable row level security;
revoke all on public.store_operations_logbook from anon, authenticated;
grant select, insert, update on public.store_operations_logbook to authenticated;

create policy logbook_shift_leader_read on public.store_operations_logbook
for select to authenticated using (
  exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = 'shift_leader' and p.active is not false and p.branch_id = store_operations_logbook.branch_id
    and lower(coalesce(p.position_title, '')) not like '%phó%' and lower(coalesce(p.position_title, '')) not like '%pho%')
);
create policy logbook_shift_leader_insert on public.store_operations_logbook
for insert to authenticated with check (
  updated_by = auth.uid() and exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = 'shift_leader' and p.active is not false and p.branch_id = store_operations_logbook.branch_id
    and lower(coalesce(p.position_title, '')) not like '%phó%' and lower(coalesce(p.position_title, '')) not like '%pho%')
);
create policy logbook_shift_leader_update on public.store_operations_logbook
for update to authenticated using (
  exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = 'shift_leader' and p.active is not false and p.branch_id = store_operations_logbook.branch_id
    and lower(coalesce(p.position_title, '')) not like '%phó%' and lower(coalesce(p.position_title, '')) not like '%pho%')
) with check (
  updated_by = auth.uid() and exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = 'shift_leader' and p.active is not false and p.branch_id = store_operations_logbook.branch_id
    and lower(coalesce(p.position_title, '')) not like '%phó%' and lower(coalesce(p.position_title, '')) not like '%pho%')
);

insert into storage.buckets (id, name, public)
values ('operations-logbook', 'operations-logbook', false)
on conflict (id) do update set public = false;

create policy logbook_shift_leader_photo_insert on storage.objects
for insert to authenticated with check (
  bucket_id = 'operations-logbook'
  and exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = 'shift_leader' and p.active is not false
    and p.branch_id = (storage.foldername(name))[1]
    and lower(coalesce(p.position_title, '')) not like '%phó%' and lower(coalesce(p.position_title, '')) not like '%pho%')
);
create policy logbook_shift_leader_photo_read on storage.objects
for select to authenticated using (
  bucket_id = 'operations-logbook'
  and exists (select 1 from public.profiles p where p.id = auth.uid()
    and p.role = 'shift_leader' and p.active is not false
    and p.branch_id = (storage.foldername(name))[1]
    and lower(coalesce(p.position_title, '')) not like '%phó%' and lower(coalesce(p.position_title, '')) not like '%pho%')
);

commit;
