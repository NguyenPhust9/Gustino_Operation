-- Approved 2026-12-26: pay per chestnut bag instead of per bill total, for all bills from 2026-12-01.
-- Only replaces how commission is read. Receipts, revenue, stock and branch targets are not modified.
begin;

-- Keep in sync with chestnutBagCommission in src/lib/billCommission.ts.
-- unit_price is the database list price at sale time, before any invoice discount.
create or replace function public.chestnut_bag_commission(p_product_id text, p_product_name text, p_unit_price numeric)
returns bigint
language sql immutable set search_path = '' as $$
  select (case
    when p_product_id in ('chestnut-110','snow-110','grilled-110') then 2000
    when p_product_id in ('chestnut-330','snow-330','grilled-330') then 5000
    when p_product_id in ('chestnut-500','snow-500','grilled-500') then 0
    when p_product_id in ('chestnut-1kg','snow-1kg','grilled-1kg') then 10000
    -- Bags added on the POS under a new id (e.g. 300g). Cakes named "Bánh hạt dẻ" do not match.
    when normalize(coalesce(p_product_name, ''), NFC) ~* '^\s*hạt dẻ (rang|nướng|tuyết)' then
      case p_unit_price when 33000 then 2000 when 95000 then 5000 when 330000 then 10000 else 0 end
    else 0
  end)::bigint
$$;
revoke all on function public.chestnut_bag_commission(text,text,numeric) from public, anon, authenticated;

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
  left join public.branch_bill_policies p on p.branch_id = r.branch_id and p.month = to_char(r.business_date, 'YYYY-MM')
  where r.seller_id = auth.uid() and r.business_date between p_from and p_to
    and (r.branch_id in ('lotte-2310','gold-coast','lotte-vt') or exists(
      select 1 from public.branch_bill_policies bp where bp.branch_id = r.branch_id and bp.month <= to_char(r.business_date, 'YYYY-MM')));
end; $$;
revoke all on function public.my_bill_commissions(date,date) from public, anon;
grant execute on function public.my_bill_commissions(date,date) to authenticated;
commit;
