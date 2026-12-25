-- Isolated fixture only; never run against the live database.
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
set role authenticated;
do $$
declare
  result jsonb;
  retried jsonb;
  receipt jsonb := '{"id":"00000000-0000-0000-0000-000000000101","branch_id":"a","discount_type":"percent","discount_value":10,"total_amount":1,"discount_amount":999999}';
  lines jsonb := '[{"product_id":"cake","quantity":1,"unit_price":1,"line_total":1},{"product_id":"nut","quantity":1,"unit_price":1,"line_total":1}]';
  bad jsonb;
  rejected boolean;
begin
  result := public.create_discounted_pos_receipt(receipt,lines);
  assert (result->>'subtotal_amount')::numeric = 51000;
  assert (result->>'discount_amount')::numeric = 5100;
  assert (result->>'total_amount')::numeric = 45900;
  assert (result->>'total_quantity')::numeric = 2;
  assert (select sum((i->>'line_total')::numeric) from jsonb_array_elements(result->'sales_receipt_items') i) = 51000;
  retried := public.create_discounted_pos_receipt(receipt || '{"discount_value":50}',lines);
  assert retried->>'idempotent' = 'true';
  assert retried->>'discount_value' = '10.00';
  assert retried->>'total_amount' = result->>'total_amount';
  assert retried->'sales_receipt_items' = result->'sales_receipt_items';

  result := public.create_discounted_pos_receipt(receipt || '{"id":"00000000-0000-0000-0000-000000000102","discount_type":"amount","discount_value":5000}',lines);
  assert (result->>'total_amount')::numeric = 46000;
  result := public.create_discounted_pos_receipt(receipt || '{"id":"00000000-0000-0000-0000-000000000103","discount_value":100}',lines);
  assert (result->>'total_amount')::numeric = 0;
  result := public.create_cashier_pos_receipt('{"branch_id":"a"}',lines);
  assert (result->>'total_amount')::numeric = 51000, 'Original full-price RPC remains compatible';

  for bad in select value from jsonb_array_elements('[
    {"discount_value":-1},{"discount_value":101},{"discount_value":1.001},
    {"discount_value":"NaN"},{"discount_value":"Infinity"},
    {"discount_type":"other"},{"discount_type":null,"discount_value":10},
    {"discount_type":"amount","discount_value":51001},
    {"discount_type":"amount","discount_value":0.5},
    {"branch_id":"b"},{"business_date":"2000-01-01"}
  ]') loop
    rejected := false;
    begin
      perform public.create_discounted_pos_receipt((receipt - 'id') || bad,lines);
    exception when others then rejected := true;
    end;
    assert rejected, format('Must reject %s',bad);
  end loop;

  perform set_config('qa.fail_stock','yes',true);
  rejected := false;
  begin
    perform public.create_discounted_pos_receipt(receipt || '{"id":"00000000-0000-0000-0000-000000000104"}',lines);
  exception when others then rejected := true;
  end;
  assert rejected, 'Stock failure must abort receipt';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.stock_calls where receipt_id='00000000-0000-0000-0000-000000000101') = 1;
  assert not exists(select 1 from public.sales_receipts where id='00000000-0000-0000-0000-000000000104');
  assert (select count(*) from public.sales_receipts) = 5, 'Rejected requests leave no receipts';
  assert (select total_amount=18000 and discount_amount=0 from public.sales_receipts where id='00000000-0000-0000-0000-000000000100');
  assert not has_function_privilege('anon','public.create_discounted_pos_receipt(jsonb,jsonb)','execute');
end $$;

update public.products set price=18005 where id='cake';
set role authenticated;
do $$ declare result jsonb; rejected boolean := false; begin
  result := public.create_discounted_pos_receipt('{"branch_id":"a","discount_type":"percent","discount_value":10}', '[{"product_id":"cake","quantity":1}]');
  assert (result->>'discount_amount')::numeric=1801, 'Half dong rounds up';
  assert (result->>'total_amount')::numeric=16204;
  result := public.create_discounted_pos_receipt('{"id":"00000000-0000-0000-0000-000000000101","branch_id":"a"}', '[{"product_id":"cake","quantity":1}]');
  assert (result->>'total_amount')::numeric=45900, 'Retry after price change retains original bill';
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
  begin
    perform public.create_discounted_pos_receipt('{"branch_id":"a","discount_type":"percent","discount_value":10}', '[{"product_id":"cake","quantity":1}]');
  exception when others then rejected := true;
  end;
  assert rejected, 'Kitchen still cannot sell';
end $$;
reset role;
