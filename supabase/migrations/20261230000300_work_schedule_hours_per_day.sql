-- Số giờ làm tính đủ 1 công (full-time: 28 công x 10 giờ = 280 giờ/tháng). Chỉ dùng để ước tính lương ở trang Xếp lịch làm.
alter table public.work_schedule_wages
  add column if not exists hours_per_day numeric not null default 10 check (hours_per_day between 1 and 24);
