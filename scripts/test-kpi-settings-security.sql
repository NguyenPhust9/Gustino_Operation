set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
select count(*) from public.save_position_kpi_targets('a', '[
 {"position":"pg_part_time","weekdayTarget":500000,"weekendTarget":650000,"monthlyTarget":13900000},
 {"position":"pg_full_time","weekdayTarget":1000000,"weekendTarget":1300000,"monthlyTarget":27800000},
 {"position":"shift_leader","weekdayTarget":300000,"weekendTarget":390000,"monthlyTarget":8340000}
]');
do $$ declare bad jsonb; base jsonb; accepted boolean; begin
  if (select count(*) from public.position_kpi_targets) <> 3 then raise exception 'Incomplete atomic save'; end if;
  select jsonb_agg(jsonb_build_object('position',position_key,'weekdayTarget',weekday_target,'weekendTarget',weekend_target,'monthlyTarget',monthly_target)) into base from public.position_kpi_targets;
  for bad in select value from jsonb_array_elements('[null,{},[],[{}],[null,null,null]]') loop
    accepted := false;
    begin perform public.save_position_kpi_targets('a',bad); accepted := true; exception when sqlstate '22023' then null; end;
    if accepted then raise exception 'Malformed payload accepted: %', bad; end if;
  end loop;
  for bad in select value from jsonb_array_elements('[0,-1,0.1,9007199254740992,"100",null]') loop
    accepted := false;
    begin perform public.save_position_kpi_targets('a',jsonb_set(base,'{0,weekdayTarget}',bad)); accepted := true; exception when sqlstate '22023' then null; end;
    if accepted then raise exception 'Bad amount accepted: %', bad; end if;
  end loop;
  accepted := false;
  begin perform public.save_position_kpi_targets('missing',base); accepted := true; exception when sqlstate '22023' then null; end;
  if accepted then raise exception 'Missing branch accepted'; end if;
  accepted := false;
  begin perform public.save_position_kpi_targets('a',jsonb_set(base,'{0,position}',base->1->'position')); accepted := true; exception when sqlstate '22023' then null; end;
  if accepted then raise exception 'Duplicate position accepted'; end if;
  if (select sum(weekday_target) from public.position_kpi_targets) <> 1800000 then raise exception 'Failed request changed targets'; end if;
  perform public.save_position_kpi_targets('b',base);
  perform public.save_position_kpi_targets('a',jsonb_set(base,'{0,weekdayTarget}','900000'));
  if (select sum(weekday_target) from public.position_kpi_targets where branch_id='b') <> 1800000 then raise exception 'Cross branch mutation'; end if;
  if exists (select 1 from public.position_kpi_targets where updated_by <> auth.uid()) then raise exception 'Audit user mismatch'; end if;
  accepted := false;
  begin update public.position_kpi_targets set weekday_target=1; accepted := true; exception when insufficient_privilege then null; end;
  if accepted then raise exception 'Direct update allowed'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
do $$ declare accepted boolean := false; begin
  if (select count(*) from public.position_kpi_targets) <> 6 then raise exception 'Active staff cannot read policy'; end if;
  begin perform public.save_position_kpi_targets('a','[]'); accepted := true; exception when insufficient_privilege then null; end;
  if accepted then raise exception 'Staff wrote policy'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000003',false);
do $$ declare accepted boolean := false; begin
  if (select count(*) from public.position_kpi_targets) <> 0 then raise exception 'Inactive account read policy'; end if;
  begin perform public.save_position_kpi_targets('a','[]'); accepted := true; exception when insufficient_privilege then null; end;
  if accepted then raise exception 'Inactive admin wrote policy'; end if;
end $$;
reset role;
set role anon;
do $$ declare accepted boolean := false; begin
  begin perform public.save_position_kpi_targets('a','[]'); accepted := true; exception when insufficient_privilege then null; end;
  if accepted then raise exception 'Anonymous RPC access'; end if;
end $$;
reset role;
delete from public.branches where id='b';
do $$ begin if (select count(*) from public.position_kpi_targets) <> 3 then raise exception 'Branch deletion did not cascade'; end if; end $$;
