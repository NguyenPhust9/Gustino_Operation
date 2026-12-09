-- Editable branch/position targets. No existing targets or historical rows are rewritten.
begin;

create table if not exists public.position_kpi_targets (
  branch_id text not null references public.branches(id) on delete cascade,
  position_key text not null check (position_key in ('pg_part_time', 'pg_full_time', 'shift_leader')),
  weekday_target bigint not null check (weekday_target between 1 and 9007199254740991),
  weekend_target bigint not null check (weekend_target between 1 and 9007199254740991),
  monthly_target bigint not null check (monthly_target between 1 and 9007199254740991),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (branch_id, position_key)
);
alter table public.position_kpi_targets enable row level security;
revoke all on public.position_kpi_targets from anon, authenticated;
grant select on public.position_kpi_targets to authenticated;
drop policy if exists position_kpi_targets_read on public.position_kpi_targets;
create policy position_kpi_targets_read on public.position_kpi_targets
  for select to authenticated using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.active is not false)
  );

create or replace function public.save_position_kpi_targets(p_branch_id text, p_targets jsonb)
returns setof public.position_kpi_targets
language plpgsql security definer set search_path = ''
as $$
declare
  item jsonb;
  field_name text;
  amount numeric;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and active is not false) then
    raise exception 'Chỉ Admin được cài đặt KPI.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.branches where id = p_branch_id) then
    raise exception 'Chi nhánh không hợp lệ.' using errcode = '22023';
  end if;
  if p_targets is null or jsonb_typeof(p_targets) <> 'array' then
    raise exception 'Cần đủ ba vị trí KPI.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_targets) <> 3 or
    (select count(distinct value->>'position') from jsonb_array_elements(p_targets)
      where value->>'position' in ('pg_part_time', 'pg_full_time', 'shift_leader')) <> 3 then
    raise exception 'Cần đủ ba vị trí KPI, không trùng lặp.' using errcode = '22023';
  end if;
  for item in select value from jsonb_array_elements(p_targets) loop
    foreach field_name in array array['weekdayTarget', 'weekendTarget', 'monthlyTarget'] loop
      if jsonb_typeof(item->field_name) is distinct from 'number' then
        raise exception 'Chỉ tiêu KPI phải là số nguyên dương.' using errcode = '22023';
      end if;
      amount := (item->>field_name)::numeric;
      if amount < 1 or amount > 9007199254740991 or amount <> trunc(amount) then
        raise exception 'Chỉ tiêu KPI phải là số nguyên dương hợp lệ.' using errcode = '22023';
      end if;
    end loop;
  end loop;
  return query
    insert into public.position_kpi_targets as target
      (branch_id, position_key, weekday_target, weekend_target, monthly_target, updated_by, updated_at)
    select p_branch_id, value->>'position', (value->>'weekdayTarget')::numeric::bigint,
      (value->>'weekendTarget')::numeric::bigint, (value->>'monthlyTarget')::numeric::bigint, auth.uid(), now()
    from jsonb_array_elements(p_targets)
    on conflict (branch_id, position_key) do update set
      weekday_target = excluded.weekday_target, weekend_target = excluded.weekend_target,
      monthly_target = excluded.monthly_target, updated_by = excluded.updated_by, updated_at = excluded.updated_at
    returning target.*;
end;
$$;
revoke all on function public.save_position_kpi_targets(text, jsonb) from public, anon;
grant execute on function public.save_position_kpi_targets(text, jsonb) to authenticated;
commit;
