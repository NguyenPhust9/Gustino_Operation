-- Approved 2027-01-01: a month without its own branch target reuses the latest earlier month's target.
-- Only replaces how commission is read. Receipts, saved targets and the bag rates are not modified.
-- Keep in sync with effectiveBillPolicy in src/lib/billCommission.ts.
begin;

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
      (select coalesce(sum(floor(i.quantity) * public.chestnut_bag_commission(i.product_id, i.product_name, i.unit_price)), 0)
        from public.sales_receipt_items i where i.receipt_id = r.id)
      else 0 end)::bigint,
    coalesce(t.revenue >= p.daily_target, false)
  from public.sales_receipts r
  join totals t on t.branch_id = r.branch_id and t.business_date = r.business_date
  left join lateral (
    select bp.daily_target from public.branch_bill_policies bp
    where bp.branch_id = r.branch_id and bp.month <= to_char(r.business_date, 'YYYY-MM')
    order by bp.month desc limit 1
  ) p on true
  where r.seller_id = auth.uid() and r.business_date between p_from and p_to
    and (r.branch_id in ('lotte-2310','gold-coast','lotte-vt') or exists(
      select 1 from public.branch_bill_policies bp where bp.branch_id = r.branch_id and bp.month <= to_char(r.business_date, 'YYYY-MM')));
end; $$;
revoke all on function public.my_bill_commissions(date,date) from public, anon;
grant execute on function public.my_bill_commissions(date,date) to authenticated;
commit;
