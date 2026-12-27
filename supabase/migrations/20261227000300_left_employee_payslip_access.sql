-- Staff who left may log in for 45 more days, only to read and confirm their own payslips.
-- Rollback: alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
begin;

-- Last day of payslip access, or null when the account has none.
create or replace function public.left_employee_payslip_until(p_role text, p_active boolean, p_end_date date)
returns date language sql immutable set search_path = '' as $$
  -- 45 days: keep in sync with PAYSLIP_ACCESS_DAYS in src/lib/employmentStatus.ts.
  select case when p_active is not false and p_role in ('staff', 'shift_leader', 'cashier', 'kitchen')
    then p_end_date + 45 end
$$;
revoke all on function public.left_employee_payslip_until(text, boolean, date) from public, anon, authenticated;

create or replace function public.my_left_employee_access()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.full_name, 'role', p.role, 'branch_id', p.branch_id,
    'end_date', p.employment_end_date,
    'payslip_until', public.left_employee_payslip_until(p.role::text, p.active, p.employment_end_date))
  from public.profiles p
  where p.id = auth.uid() and p.employment_status = 'ended'
$$;
revoke all on function public.my_left_employee_access() from public, anon;
grant execute on function public.my_left_employee_access() to authenticated;

-- jsonb on purpose: a table result would let callers embed other tables.
create or replace function public.my_left_employee_payslips()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(e) order by e.published_at desc), '[]'::jsonb)
  from (select * from public.payroll_entries
    where employee_id = auth.uid() and published_at is not null
    order by published_at desc limit 24) e
$$;
revoke all on function public.my_left_employee_payslips() from public, anon;
grant execute on function public.my_left_employee_payslips() to authenticated;

-- PostgREST runs this before every API request.
create or replace function public.guard_left_employee_requests()
returns void language plpgsql stable security definer set search_path = '' as $$
declare
  p record;
  today date;
  path text;
begin
  if auth.uid() is null then return; end if;
  select role::text as role, active, employment_status, employment_end_date into p
  from public.profiles where id = auth.uid();
  if not found or p.employment_status is distinct from 'ended' or p.role = 'admin' then return; end if;
  today := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  if p.employment_end_date > today then return; end if;
  path := regexp_replace(coalesce(current_setting('request.path', true), ''), '^/rest/v1', '');
  if path = '/rpc/my_left_employee_access' then return; end if;
  if today <= public.left_employee_payslip_until(p.role, p.active, p.employment_end_date)
    and path in ('/rpc/my_left_employee_payslips', '/rpc/mark_own_payslip_viewed', '/rpc/confirm_own_payslip') then
    return;
  end if;
  raise sqlstate 'PT403' using message = 'Tài khoản đã nghỉ việc, chỉ còn xem được phiếu lương.';
end; $$;
revoke all on function public.guard_left_employee_requests() from public;
grant execute on function public.guard_left_employee_requests() to anon, authenticated, service_role;

create or replace function public.sync_login_lock_with_employment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  if new.employment_status = 'ended' and new.role <> 'admin'
    and (new.employment_end_date is null or new.employment_end_date <= today) then
    -- Within the payslip window the login stays open; the request guard limits it.
    update auth.users set banned_until = case
      when today <= public.left_employee_payslip_until(new.role::text, new.active, new.employment_end_date) then null
      else now() + interval '100 years' end
    where id = new.id;
    delete from auth.sessions where user_id = new.id;
  elsif old.employment_status = 'ended' and new.active is not false then
    -- Deleted accounts (active = false) stay banned.
    update auth.users set banned_until = null where id = new.id;
  end if;
  return null;
end; $$;
revoke all on function public.sync_login_lock_with_employment() from public, anon, authenticated;

-- Guard first, then reopen logins that are still inside the 45 days.
alter role authenticator set pgrst.db_pre_request = 'public.guard_left_employee_requests';
update public.profiles set employment_status = employment_status where employment_status = 'ended';
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
commit;
