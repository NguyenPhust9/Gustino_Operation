-- Báo n8n mỗi khi có đơn đặt bếp mới: mỗi ĐƠN một lần gọi, không phải mỗi món một lần.
-- Địa chỉ và khóa nằm trong Vault (n8n_order_webhook_url, n8n_order_webhook_token), không ghi trong mã nguồn.
-- Tắt: xóa secret n8n_order_webhook_url, hoặc drop trigger supply_requests_notify_n8n.
begin;

create extension if not exists pg_net;

create or replace function public.notify_n8n_new_supply_orders()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_url text;
  v_token text;
  v_order record;
begin
  select max(decrypted_secret) filter (where name = 'n8n_order_webhook_url'),
         max(decrypted_secret) filter (where name = 'n8n_order_webhook_token')
    into v_url, v_token
  from vault.decrypted_secrets
  where name in ('n8n_order_webhook_url', 'n8n_order_webhook_token');
  if coalesce(v_url, '') = '' or coalesce(v_token, '') = '' then return null; end if;

  for v_order in
    select jsonb_build_object(
      'event', 'order.created',
      'code', i.order_code,
      'branchId', i.branch_id,
      'branch', coalesce(max(b.name), i.branch_id),
      'orderedBy', max(i.requested_by_name),
      'orderedAt', to_char(min(i.created_at) at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"'),
      'deliveryDate', coalesce(to_char(max(i.requested_delivery_date), 'YYYY-MM-DD'), ''),
      'deliveryPeriod', case max(i.requested_delivery_period) when 'morning' then 'Sáng' when 'noon' then 'Trưa' when 'afternoon' then 'Chiều' else '' end,
      'items', jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', trim_scale(i.quantity), 'unit', i.unit, 'note', i.note) order by i.product_name)
    ) as body
    from new_rows i
    left join public.branches b on b.id = i.branch_id
    where i.status = 'pending'
    group by i.order_code, i.branch_id
    order by i.order_code
  loop
    perform net.http_post(
      url := v_url,
      body := v_order.body,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-gustino-order-token', v_token),
      timeout_milliseconds := 10000
    );
  end loop;
  return null;
exception when others then
  -- n8n trục trặc không bao giờ được làm hỏng việc đặt đơn.
  raise warning 'notify_n8n_new_supply_orders: %', sqlerrm;
  return null;
end $$;
revoke all on function public.notify_n8n_new_supply_orders() from public, anon, authenticated;

drop trigger if exists supply_requests_notify_n8n on public.supply_requests;
create trigger supply_requests_notify_n8n
after insert on public.supply_requests
referencing new table as new_rows
for each statement execute function public.notify_n8n_new_supply_orders();

commit;
