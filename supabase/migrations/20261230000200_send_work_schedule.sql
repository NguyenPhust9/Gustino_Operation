-- Admin gửi lịch đã xếp sang Lịch đăng ký ca của nhân viên.
-- Đọc thẳng work_schedule_entries (không tin giờ do trình duyệt gửi). Không bao giờ sửa ngày đã qua hay ca đã chấm công;
-- ngày nhân viên đã đăng ký khác chỉ thay khi admin chọn thay đúng ngày đó. Mọi thay đổi nằm trong một giao dịch.
begin;

create or replace function public.admin_send_work_schedule(p_days jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor public.profiles;
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_day record;
  v_plan public.work_schedule_entries;
  v_person public.profiles;
  v_wanted text[];
  v_current text[];
  v_before jsonb;
  v_sent integer := 0;
  v_replaced integer := 0;
  v_same integer := 0;
  v_skipped jsonb := '[]'::jsonb;
  v_reason text;
begin
  select * into v_actor from public.profiles where id = auth.uid() and active = true;
  if v_actor.role is distinct from 'admin'::public.app_role then
    raise exception 'Chỉ Admin hệ thống được gửi lịch cho nhân viên.';
  end if;
  if jsonb_typeof(p_days) is distinct from 'array' or jsonb_array_length(p_days) > 3000 then
    raise exception 'Danh sách ngày gửi không hợp lệ.';
  end if;

  for v_day in
    select (item->>'employeeId')::uuid as employee_id, (item->>'workDate')::date as work_date, bool_or(coalesce((item->>'replace')::boolean, false)) as replace
    from jsonb_array_elements(p_days) item
    group by 1, 2
    order by 1, 2
  loop
    v_reason := null;
    v_plan := null;
    v_person := null;
    select * into v_plan from public.work_schedule_entries where employee_id = v_day.employee_id and work_date = v_day.work_date;
    select * into v_person from public.profiles where id = v_day.employee_id for share;

    if v_day.work_date < v_today then v_reason := 'past';
    elsif v_plan.employee_id is null or v_plan.status <> 'work' then v_reason := 'no_plan';
    elsif v_person.id is null or not v_person.active or v_person.role in ('admin', 'manager', 'supmt')
      or (v_person.employment_status = 'ended' and (v_person.employment_end_date is null or v_person.employment_end_date <= v_day.work_date)) then v_reason := 'inactive';
    elsif exists (
      select 1 from jsonb_array_elements(v_plan.segments) segment
      where not exists (select 1 from public.branches b where b.id = segment->>'branchId')
        or (not coalesce(v_person.can_roam_branches, false) and v_person.branch_id is distinct from segment->>'branchId')
    ) then v_reason := 'branch';
    end if;

    if v_reason is null then
      -- Khóa ca của ngày này để không chạy đua với lúc nhân viên chấm công hoặc tự sửa ca.
      perform 1 from public.shift_registrations where user_id = v_day.employee_id and work_date = v_day.work_date for update;
      select array_agg(format('%s-%s@%s', segment->>'start', segment->>'end', segment->>'branchId') order by segment->>'start') into v_wanted
      from jsonb_array_elements(v_plan.segments) segment;
      select array_agg(format('%s-%s@%s', to_char(start_time, 'HH24:MI'), to_char(end_time, 'HH24:MI'), branch_id) order by start_time), jsonb_agg(to_jsonb(r))
      into v_current, v_before
      from public.shift_registrations r
      where r.user_id = v_day.employee_id and r.work_date = v_day.work_date and r.status <> 'rejected';

      if v_current = v_wanted then
        v_same := v_same + 1;
        continue;
      end if;
      if exists (
        select 1 from public.attendance_records a join public.shift_registrations r on r.id = a.shift_registration_id
        where r.user_id = v_day.employee_id and r.work_date = v_day.work_date
      ) then v_reason := 'attended';
      elsif v_current is not null and not v_day.replace then v_reason := 'different';
      end if;
    end if;

    if v_reason is not null then
      v_skipped := v_skipped || jsonb_build_object('employeeId', v_day.employee_id, 'workDate', v_day.work_date, 'reason', v_reason);
      continue;
    end if;

    delete from public.shift_registrations where user_id = v_day.employee_id and work_date = v_day.work_date;
    insert into public.shift_registrations (user_id, branch_id, shift_id, work_date, start_time, end_time, status, note, reviewed_by, reviewed_at, employment_type, position_title)
    select v_day.employee_id, s.branch_id, case when s.ordinal = 1 then shift.id end, v_day.work_date, s.start_time, s.end_time, 'approved',
      -- Bảng lịch ca chỉ hiện ca thứ hai trong ngày khi ghi chú có chữ "bổ sung".
      case when s.ordinal > 1 then 'Ca bổ sung trong ngày' when shift.id is null then 'Ca tùy chỉnh' else '' end,
      v_actor.id, now(), v_person.employment_type, v_person.position_title
    from (
      select row_number() over (order by segment->>'start') as ordinal, segment->>'branchId' as branch_id, (segment->>'start')::time as start_time, (segment->>'end')::time as end_time
      from jsonb_array_elements(v_plan.segments) segment
    ) s
    left join lateral (
      select w.id from public.shifts w
      where w.branch_id = s.branch_id and w.active and w.start_time = s.start_time and w.end_time = s.end_time
      order by w.id limit 1
    ) shift on true;

    if v_current is null then
      v_sent := v_sent + 1;
    else
      v_replaced := v_replaced + 1;
      insert into public.control_audit_entries (actor_id, actor_name, module, action, detail, before_value, after_value, reason)
      values (v_actor.id, v_actor.full_name, 'attendance', 'admin_send_work_schedule',
        format('Thay ca đăng ký của %s ngày %s bằng lịch admin xếp', v_person.full_name, to_char(v_day.work_date, 'DD/MM/YYYY')),
        v_before::text, v_plan.segments::text, 'Admin gửi lịch cho nhân viên');
    end if;
  end loop;

  return jsonb_build_object('sent', v_sent, 'replaced', v_replaced, 'same', v_same, 'skipped', v_skipped);
end;
$$;

revoke all on function public.admin_send_work_schedule(jsonb) from public, anon;
grant execute on function public.admin_send_work_schedule(jsonb) to authenticated;

commit;
