-- Local isolated cluster only. Failure aborts the runner.
create function public.assert_true(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'ASSERT: %', message; end if; end $$;
select public.assert_true((select count(*) = 3 from public.branch_bill_policies), 'December seed');
insert into public.sales_receipts(id, branch_id, business_date, seller_id, total_amount) values
('10000000-0000-0000-0000-000000000001','lotte-2310','2026-12-09','00000000-0000-0000-0000-000000000002',32999),
('10000000-0000-0000-0000-000000000002','lotte-2310','2026-12-09','00000000-0000-0000-0000-000000000002',33000),
('10000000-0000-0000-0000-000000000003','lotte-2310','2026-12-09','00000000-0000-0000-0000-000000000002',94999),
('10000000-0000-0000-0000-000000000004','lotte-2310','2026-12-09','00000000-0000-0000-0000-000000000002',95000),
('10000000-0000-0000-0000-000000000005','lotte-2310','2026-12-09','00000000-0000-0000-0000-000000000002',329999),
('10000000-0000-0000-0000-000000000006','lotte-2310','2026-12-09','00000000-0000-0000-0000-000000000002',330000),
('10000000-0000-0000-0000-000000000007','lotte-2310','2026-12-09','00000000-0000-0000-0000-000000000004',1084003);
insert into public.sales_receipt_items(receipt_id, product_id, product_name, quantity, unit_price) values
('10000000-0000-0000-0000-000000000001','cake-box','Bánh hạt dẻ hộp 4 cái',3,36000),
('10000000-0000-0000-0000-000000000002','chestnut-110','Hạt dẻ rang 110g',1,33000),
('10000000-0000-0000-0000-000000000003','snow-110','Hạt dẻ tuyết 110g',1,33000),
('10000000-0000-0000-0000-000000000003','snow-500','Hạt dẻ tuyết 500g',1,165000),
('10000000-0000-0000-0000-000000000004','custom-menu-tp-hd-300','Hạt dẻ rang 300g',1,95000),
('10000000-0000-0000-0000-000000000005','grilled-330','Hạt dẻ nướng 300g',1,95000),
('10000000-0000-0000-0000-000000000006','chestnut-1kg','Hạt dẻ rang 1kg',1,330000),
('10000000-0000-0000-0000-000000000007','chestnut-1kg','Hạt dẻ rang 1kg',3,330000);
select public.assert_true(public.chestnut_bag_commission('x','Bánh hạt dẻ rang',95000) = 0, 'Cake at bag price');
select public.assert_true(public.chestnut_bag_commission('x', normalize('Hạt dẻ nướng 300g', NFD),95000) = 5000, 'Decomposed Vietnamese');
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';
select public.assert_true((select count(*) = 6 and sum(commission) = 24000 and bool_and(qualified) from public.my_bill_commissions('2026-12-01','2026-12-31')), 'Own bills only, includes all sellers revenue');
select public.assert_true((select array_agg(commission order by total_amount) = array[0,2000,2000,5000,5000,10000]::bigint[] from public.my_bill_commissions('2026-12-09','2026-12-09')), 'SQL tiers match TS');
do $$ begin
  begin perform public.save_branch_bill_policy('lotte-2310','2026-12',1); raise exception 'STAFF WRITE SUCCEEDED'; exception when insufficient_privilege then null; end;
  begin update public.branch_bill_policies set daily_target = 1; raise exception 'DIRECT WRITE SUCCEEDED'; exception when insufficient_privilege then null; end;
  begin perform public.my_bill_commissions('2026-12-10','2026-12-09'); raise exception 'INVALID RANGE ACCEPTED'; exception when invalid_parameter_value then null; end;
end $$;
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000003';
do $$ begin
  begin perform public.my_bill_commissions('2026-12-01','2026-12-31'); raise exception 'INACTIVE READ SUCCEEDED'; exception when insufficient_privilege then null; end;
  begin perform public.save_branch_bill_policy('lotte-2310','2026-12',1); raise exception 'INACTIVE WRITE SUCCEEDED'; exception when insufficient_privilege then null; end;
end $$;
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
do $$ declare n numeric; begin
  foreach n in array array[0,-1,0.5,9007199254740992,'NaN'::numeric] loop
    begin perform public.save_branch_bill_policy('lotte-2310','2026-12',n); raise exception 'INVALID TARGET ACCEPTED'; exception when invalid_parameter_value then null; end;
  end loop;
  begin perform public.save_branch_bill_policy('lotte-2310','2026-13',1); raise exception 'INVALID MONTH ACCEPTED'; exception when invalid_parameter_value then null; end;
  begin perform public.save_branch_bill_policy('lotte-2310','2026-11',1); raise exception 'OLD MONTH ACCEPTED'; exception when invalid_parameter_value then null; end;
  begin perform public.save_branch_bill_policy('missing','2026-12',1); raise exception 'UNKNOWN BRANCH ACCEPTED'; exception when invalid_parameter_value then null; end;
end $$;
select public.save_branch_bill_policy('lotte-2310','2026-12',2000001);
set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';
select public.assert_true((select sum(commission) = 0 and not bool_or(qualified) from public.my_bill_commissions('2026-12-01','2026-12-31')), 'Target minus 1 disqualifies entire day');
reset role;
update public.branch_bill_policies set daily_target = 2000000 where branch_id = 'lotte-2310';
delete from public.sales_receipts where id = '10000000-0000-0000-0000-000000000007';
set role authenticated;
select public.assert_true((select sum(commission) = 0 from public.my_bill_commissions('2026-12-01','2026-12-31')), 'Cancelled receipt removes qualification');
reset role;
update public.sales_receipts set business_date = '2027-01-01', total_amount = 5000000;
set role authenticated;
select public.assert_true((select count(*) = 6 and sum(commission) = 24000 and bool_and(qualified) from public.my_bill_commissions('2027-01-01','2027-01-31')), 'Missing January policy reuses December, without duplicate bills');
reset role;
insert into public.branch_bill_policies(branch_id, month, daily_target) values ('lotte-2310','2027-01',99000000), ('lotte-2310','2027-02',1);
set role authenticated;
select public.assert_true((select count(*) = 6 and sum(commission) = 0 from public.my_bill_commissions('2027-01-01','2027-01-31')), 'Own month target wins over earlier and later months');
reset role;
set role anon;
do $$ begin
  begin perform public.my_bill_commissions('2026-12-01','2026-12-31'); raise exception 'ANON READ SUCCEEDED'; exception when insufficient_privilege then null; end;
  begin perform public.save_branch_bill_policy('lotte-2310','2026-12',1); raise exception 'ANON WRITE SUCCEEDED'; exception when insufficient_privilege then null; end;
end $$;
reset role;
select 'BILL_COMMISSION_SECURITY_OK';
