-- Staff marked as ended can no longer log in; switching them back unlocks the account.
-- profiles.active is left alone on purpose: turning it off would hide their past
-- attendance from timesheets and payroll.
begin;
create or replace function public.sync_login_lock_with_employment()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.employment_status = 'ended' and new.role <> 'admin'
    and (new.employment_end_date is null
      or new.employment_end_date <= (now() at time zone 'Asia/Ho_Chi_Minh')::date) then
    update auth.users set banned_until = now() + interval '100 years' where id = new.id;
    delete from auth.sessions where user_id = new.id;
  elsif old.employment_status = 'ended' and new.active is not false then
    -- Deleted accounts (active = false) stay banned.
    update auth.users set banned_until = null where id = new.id;
  end if;
  return null;
end; $$;
revoke all on function public.sync_login_lock_with_employment() from public, anon, authenticated;

drop trigger if exists sync_login_lock_with_employment on public.profiles;
create trigger sync_login_lock_with_employment
after update of employment_status, employment_end_date on public.profiles
for each row execute function public.sync_login_lock_with_employment();

-- Apply to staff already marked as ended (fires the trigger; values do not change).
update public.profiles set employment_status = employment_status
where employment_status = 'ended';
commit;
