-- Mã đơn đặt bếp: DDMMYYYY-NNN, đếm lại từ 001 mỗi ngày (giờ Việt Nam), chung cho mọi chi nhánh.
-- Các món gửi cùng một lần dùng chung mã. Mã đã cấp không đổi và không cấp lại, kể cả khi đơn bị xóa.
begin;

lock table public.supply_requests in share row exclusive mode;

alter table public.supply_requests add column if not exists order_code text;

create table if not exists public.supply_order_counters (
  order_day date primary key,
  last_number integer not null check (last_number > 0)
);
alter table public.supply_order_counters enable row level security;
revoke all on public.supply_order_counters from public, anon, authenticated;

create or replace function public.format_supply_order_code(p_day date, p_number integer)
returns text language sql immutable set search_path = '' as $$
  select to_char(p_day, 'DDMMYYYY') || '-' || lpad(p_number::text, greatest(3, length(p_number::text)), '0')
$$;

create or replace function public.assign_supply_order_code()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (new.created_at at time zone 'Asia/Ho_Chi_Minh')::date;
  v_number integer;
begin
  if tg_op = 'UPDATE' then
    new.order_code := old.order_code;
    return new;
  end if;
  -- Món cùng một lần gửi: dùng lại mã của món đã ghi trước đó trong cùng lệnh.
  select r.order_code into new.order_code
  from public.supply_requests r
  where r.created_at = new.created_at
    and r.branch_id = new.branch_id
    and r.requested_by is not distinct from new.requested_by
    and r.requested_delivery_date is not distinct from new.requested_delivery_date
    and r.requested_delivery_period is not distinct from new.requested_delivery_period
    and r.order_code is not null
  limit 1;
  if new.order_code is null then
    insert into public.supply_order_counters as c (order_day, last_number) values (v_day, 1)
    on conflict (order_day) do update set last_number = c.last_number + 1
    returning c.last_number into v_number;
    new.order_code := public.format_supply_order_code(v_day, v_number);
  end if;
  return new;
end $$;
revoke all on function public.assign_supply_order_code() from public, anon, authenticated;

drop trigger if exists supply_requests_order_code on public.supply_requests;

-- Đơn cũ: đánh số theo thứ tự đặt trong ngày.
with orders as (
  select id, created_at, branch_id, requested_by, requested_delivery_date, requested_delivery_period,
    (created_at at time zone 'Asia/Ho_Chi_Minh')::date as order_day
  from public.supply_requests where order_code is null
), numbered as (
  select id, order_day,
    dense_rank() over (partition by order_day order by created_at, branch_id, requested_by, requested_delivery_date, requested_delivery_period)
      + coalesce((select c.last_number from public.supply_order_counters c where c.order_day = orders.order_day), 0) as order_number
  from orders
)
update public.supply_requests r
set order_code = public.format_supply_order_code(n.order_day, n.order_number::integer)
from numbered n where n.id = r.id;

insert into public.supply_order_counters as c (order_day, last_number)
select (created_at at time zone 'Asia/Ho_Chi_Minh')::date, max(split_part(order_code, '-', 2)::integer)
from public.supply_requests group by 1
on conflict (order_day) do update set last_number = greatest(c.last_number, excluded.last_number);

create trigger supply_requests_order_code
before insert or update on public.supply_requests
for each row execute function public.assign_supply_order_code();

commit;
notify pgrst, 'reload schema';
