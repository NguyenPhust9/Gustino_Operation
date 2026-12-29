\set ON_ERROR_STOP 1
do $$ begin
  assert (select array_agg(distinct order_code order by order_code) from supply_requests) = array['28122026-001','29122026-001','29122026-002'], 'backfill';
  assert (select count(distinct order_code) from supply_requests where product_name in ('old1','old2')) = 1, 'same order, same code';
  assert (select order_code from supply_requests where product_name='late') = '29122026-001', 'Vietnam day, not UTC';
end $$;
set role authenticated;
-- one statement, two orders (3 + 1 items); the client cannot choose a code
insert into supply_requests(branch_id,product_name,requested_by,requested_delivery_date,requested_delivery_period,order_code,created_at) values
 ('a','n1','00000000-0000-0000-0000-000000000001','2026-12-31','morning','HACK','2026-12-29 05:00+00'),
 ('a','n2','00000000-0000-0000-0000-000000000001','2026-12-31','morning',null,'2026-12-29 05:00+00'),
 ('b','n3','00000000-0000-0000-0000-000000000001','2026-12-31','morning',null,'2026-12-29 05:00+00'),
 ('a','n4','00000000-0000-0000-0000-000000000001','2026-12-31','morning',null,'2026-12-29 05:00+00');
update supply_requests set order_code='HACK', product_name='n1b' where product_name='n1';
delete from supply_requests where product_name='n3';
insert into supply_requests(branch_id,product_name,created_at) values ('b','n5','2026-12-29 06:00+00'),('b','n6','2026-12-29 17:30+00');
do $$ begin
  assert (select array_agg(product_name||'='||order_code order by product_name) from supply_requests where product_name like 'n%')
    = array['n1b=29122026-003','n2=29122026-003','n4=29122026-003','n5=29122026-005','n6=30122026-001'],
    (select array_agg(product_name||'='||order_code order by product_name)::text from supply_requests);
  begin
    perform 1 from supply_order_counters; raise exception 'counters readable';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin assert public.format_supply_order_code('2026-12-29',1000)='29122026-1000'; end $$;
