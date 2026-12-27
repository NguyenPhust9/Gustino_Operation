-- Hide employees who have left from the shared shift-registration board.
-- Based on the function live in production on 2026-12-27. Only the last filter is new;
-- registrations, attendance, payroll and login accounts are not modified.
begin;
create or replace function public.list_schedule_people()
returns table(id uuid, profile_id uuid, full_name text, branch_id text, active boolean, employment_type text, position_title text, sort_order integer)
language sql
stable security definer
set search_path to 'public'
as $function$
  select
    person.id,
    person.profile_id,
    person.full_name,
    person.branch_id,
    person.active,
    person.employment_type,
    person.position_title,
    person.sort_order
  from public.schedule_people person
  where person.active = true
    and (
      person.branch_id = (public.current_profile()).branch_id
      or (
        (public.current_profile()).role in ('manager', 'admin')
        and public.can_manage_branch(person.branch_id)
      )
    )
    -- Same rule as hasLeftCompany in src/lib/employmentStatus.ts.
    and not exists (
      select 1 from public.profiles profile
      where profile.id = person.profile_id
        and profile.employment_status = 'ended'
        and (profile.employment_end_date is null
          or profile.employment_end_date <= (now() at time zone 'Asia/Ho_Chi_Minh')::date)
    )
  order by person.sort_order, person.full_name;
$function$;
commit;
