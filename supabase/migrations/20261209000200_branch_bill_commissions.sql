begin;
create table if not exists public.branch_bill_policies (
  branch_id text not null references public.branches(id) on delete cascade,
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and month >= '2026-12'),
  daily_target bigint not null check (daily_target between 1 and 9007199254740991),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (branch_id, month)
);
insert into public.branch_bill_policies(branch_id, month, daily_target)
select b.id, '2026-12', case when b.id = 'lotte-2310' then 2000000 else 3000000 end
from public.branches b where b.id in ('lotte-2310','gold-coast','lotte-vt')
on conflict do nothing;
alter table public.branch_bill_policies enable row level security;
revoke all on public.branch_bill_policies from anon, authenticated;
grant select on public.branch_bill_policies to authenticated;
drop policy if exists branch_bill_policies_read on public.branch_bill_policies;
create policy branch_bill_policies_read on public.branch_bill_policies for select to authenticated
using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.active is not false));

create or replace function public.save_branch_bill_policy(p_branch_id text, p_month text, p_daily_target numeric)
returns setof public.branch_bill_policies
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and active is not false) then
    raise exception 'Chỉ Admin được cài đặt hoa hồng bill.' using errcode = '42501';
  end if;
  if p_month is null or p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' or p_month < '2026-12'
    or p_daily_target is null or p_daily_target < 1 or p_daily_target > 9007199254740991
    or p_daily_target <> trunc(p_daily_target)
    or not exists (select 1 from public.branches where id = p_branch_id) then
    raise exception 'Tháng, chi nhánh hoặc chỉ tiêu không hợp lệ.' using errcode = '22023';
  end if;
  return query insert into public.branch_bill_policies as policy(branch_id, month, daily_target, updated_by)
  values (p_branch_id, p_month, p_daily_target::bigint, auth.uid())
  on conflict(branch_id, month) do update set daily_target = excluded.daily_target, updated_by = auth.uid(), updated_at = now()
  returning policy.*;
end; $$;
revoke all on function public.save_branch_bill_policy(text,text,numeric) from public, anon;
grant execute on function public.save_branch_bill_policy(text,text,numeric) to authenticated;

-- Calculate the full branch total before restricting the output to the caller's bills.
-- No other seller's receipt details or arbitrary employee-id argument are exposed.
create or replace function public.my_bill_commissions(p_from date, p_to date)
returns table(id uuid, branch_id text, business_date date, total_amount numeric, commission bigint, qualified boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.profiles where profiles.id = auth.uid() and active is not false) then
    raise exception 'Phiên đăng nhập không hợp lệ.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 366 then
    raise exception 'Khoảng ngày không hợp lệ.' using errcode = '22023';
  end if;
  return query
  with days as (
    select distinct r.branch_id, r.business_date from public.sales_receipts r
    where r.seller_id = auth.uid() and r.business_date between p_from and p_to and r.business_date >= date '2026-12-01'
  ), totals as (
    select r.branch_id, r.business_date, sum(r.total_amount) as revenue
    from public.sales_receipts r join days d on d.branch_id = r.branch_id and d.business_date = r.business_date
    group by r.branch_id, r.business_date
  )
  select r.id, r.branch_id, r.business_date, r.total_amount::numeric,
    (case when t.revenue >= p.daily_target then
      case when r.total_amount >= 330000 then 10000 when r.total_amount >= 95000 then 5000 when r.total_amount >= 33000 then 2000 else 0 end
      else 0 end)::bigint,
    coalesce(t.revenue >= p.daily_target, false)
  from public.sales_receipts r
  join totals t on t.branch_id = r.branch_id and t.business_date = r.business_date
  left join public.branch_bill_policies p on p.branch_id = r.branch_id and p.month = to_char(r.business_date, 'YYYY-MM')
  where r.seller_id = auth.uid() and r.business_date between p_from and p_to
    and (r.branch_id in ('lotte-2310','gold-coast','lotte-vt') or exists(
      select 1 from public.branch_bill_policies bp where bp.branch_id = r.branch_id and bp.month <= to_char(r.business_date, 'YYYY-MM')));
end; $$;
revoke all on function public.my_bill_commissions(date,date) from public, anon;
grant execute on function public.my_bill_commissions(date,date) to authenticated;
commit;
