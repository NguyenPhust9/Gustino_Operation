-- Lịch làm do ADMIN xếp (kế hoạch) và mức lương dùng để ước tính.
-- Độc lập hoàn toàn với shift_registrations, schedule_entries, attendance_records và payroll_*:
-- không có trigger, không bảng nào khác đọc hay ghi sang.
begin;

create table if not exists public.work_schedule_entries (
  employee_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,
  -- work = đi làm (theo segments); OFF = nghỉ.
  status text not null default 'work' check (status in ('work', 'OFF')),
  -- [{"start":"06:30","end":"14:30","branchId":"dongden"}], tối đa 4 ca mỗi ngày.
  segments jsonb not null default '[]'::jsonb,
  extra_hours numeric(5,2) not null default 0 check (extra_hours between 0 and 24),
  note text not null default '' check (length(note) <= 300),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (employee_id, work_date),
  check (jsonb_typeof(segments) = 'array' and jsonb_array_length(segments) <= 4),
  check ((status = 'work') = (jsonb_array_length(segments) > 0)),
  check (status = 'work' or extra_hours = 0)
);
create index if not exists work_schedule_entries_date_idx on public.work_schedule_entries(work_date);

-- scope = 'leader' | 'full_time' | 'part_time' (mức chung) hoặc id nhân viên (mức riêng).
-- Mỗi mức áp dụng từ tháng `period` tới khi có mức mới, nên đổi lương không làm đổi các tháng trước.
-- Dòng để trống hết = bỏ mức riêng kể từ tháng đó.
create table if not exists public.work_schedule_wages (
  scope text not null check (length(scope) between 1 and 60),
  period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  monthly_salary numeric check (monthly_salary > 0),
  standard_days numeric check (standard_days between 1 and 31),
  hourly_rate numeric check (hourly_rate > 0),
  overtime_multiplier numeric not null default 1 check (overtime_multiplier between 0 and 10),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (scope, period)
);

alter table public.work_schedule_entries enable row level security;
alter table public.work_schedule_wages enable row level security;
revoke all on public.work_schedule_entries, public.work_schedule_wages from public, anon, authenticated;
grant select, insert, update, delete on public.work_schedule_entries, public.work_schedule_wages to authenticated;

drop policy if exists "admin manages work schedule" on public.work_schedule_entries;
create policy "admin manages work schedule" on public.work_schedule_entries
  for all to authenticated
  using ((select (public.current_profile()).role) = 'admin'::public.app_role)
  with check ((select (public.current_profile()).role) = 'admin'::public.app_role);
drop policy if exists "admin manages work schedule wages" on public.work_schedule_wages;
create policy "admin manages work schedule wages" on public.work_schedule_wages
  for all to authenticated
  using ((select (public.current_profile()).role) = 'admin'::public.app_role)
  with check ((select (public.current_profile()).role) = 'admin'::public.app_role);

commit;
