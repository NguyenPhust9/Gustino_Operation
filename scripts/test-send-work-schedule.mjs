// Isolated throwaway PostgreSQL: sending the roster never touches past days, attended shifts or unconfirmed differences.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const bin = 'C:/Program Files/PostgreSQL/17/bin/'
const root = mkdtempSync(join(tmpdir(), 'gustino-send-'))
const data = join(root, 'cluster'), port = String(57000 + Math.floor(Math.random() * 900))
const run = (sql) => {
  const file = join(root, 'q.sql'); writeFileSync(file, sql)
  return execFileSync(`${bin}psql.exe`, ['-X', '-qAt', '-h', '127.0.0.1', '-p', port, '-U', 'qa', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }).trim()
}
execFileSync(`${bin}initdb.exe`, ['-D', data, '-U', 'qa', '-A', 'trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' })
execFileSync(`${bin}pg_ctl.exe`, ['-D', data, '-l', join(root, 'log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start'], { stdio: 'ignore' })
try {
  const id = (n) => `00000000-0000-0000-0000-00000000000${n}`
  run(`create role anon; create role authenticated; create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('qa.uid', true), '')::uuid $$; grant usage on schema auth to authenticated;
create type public.app_role as enum ('admin','manager','supmt','shift_leader','staff');
create type public.shift_registration_status as enum ('pending','approved','rejected');
create table public.branches(id text primary key); insert into public.branches values ('a'),('b');
create table public.profiles(id uuid primary key, full_name text, role public.app_role, branch_id text, active boolean default true, can_roam_branches boolean default false, employment_type text, position_title text, employment_status text, employment_end_date date);
insert into public.profiles(id,full_name,role,branch_id,can_roam_branches,employment_type,employment_status,employment_end_date) values ('${id(1)}','Admin','admin',null,false,null,null,null),('${id(2)}','Lead','shift_leader','a',false,'leader',null,null),('${id(3)}','Full','staff','a',false,'full_time','working',null),('${id(4)}','Roam','staff','a',true,'part_time','working',null),('${id(5)}','Gone','staff','a',false,'part_time','ended','2020-01-01');
create function public.current_profile() returns public.profiles language sql stable security definer as $$ select * from public.profiles where id = auth.uid() $$;
create table public.shifts(id uuid primary key default gen_random_uuid(), branch_id text, start_time time, end_time time, active boolean default true);
insert into public.shifts(branch_id,start_time,end_time) values ('a','14:00','22:00'),('a','14:00','22:00');
create table public.shift_registrations(id uuid primary key default gen_random_uuid(), user_id uuid not null, branch_id text not null references branches(id), shift_id uuid, work_date date not null, start_time time not null, end_time time not null, status public.shift_registration_status not null default 'pending', note text not null default '', reviewed_by uuid, reviewed_at timestamptz, rejection_reason text, created_at timestamptz not null default now(), employment_type text, position_title text, unique(user_id,work_date,start_time,end_time));
create table public.attendance_records(id uuid primary key default gen_random_uuid(), shift_registration_id uuid references public.shift_registrations(id) on delete cascade);
create table public.control_audit_entries(id uuid primary key default gen_random_uuid(), actor_id uuid, actor_name text, module text, action text, detail text, before_value text, after_value text, reason text);`)
  for (const file of ['20261230000100_admin_work_schedule.sql', '20261230000200_send_work_schedule.sql', '20261230000200_send_work_schedule.sql']) run(readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), 'utf8'))
  const today = run("select (now() at time zone 'Asia/Ho_Chi_Minh')::date")
  const day = (offset) => run(`select date '${today}' + ${offset}`)
  const D = Object.fromEntries([-1, 0, 1, 2, 3, 4].map((offset) => [offset, day(offset)]))
  const seg = (start, end, branchId = 'a') => ({ start, end, branchId })
  const plan = (n, offset, ...segments) => run(`insert into work_schedule_entries(employee_id,work_date,status,segments) values ('${id(n)}','${D[offset]}','${segments.length ? 'work' : 'OFF'}','${JSON.stringify(segments)}') on conflict (employee_id,work_date) do update set status=excluded.status, segments=excluded.segments`)
  const reg = (n, offset, start, end) => run(`insert into shift_registrations(user_id,branch_id,work_date,start_time,end_time,status) values ('${id(n)}','a','${D[offset]}','${start}','${end}','approved') returning id`)
  const send = (as, ...days) => JSON.parse(run(`set role authenticated; set qa.uid='${id(as)}'; select admin_send_work_schedule('${JSON.stringify(days.map(([n, offset, replace = false]) => ({ employeeId: id(n), workDate: D[offset], replace })))}')`))
  const regs = (n, offset) => run(`select coalesce(string_agg(to_char(start_time,'HH24:MI')||'-'||to_char(end_time,'HH24:MI')||'@'||branch_id||':'||(shift_id is not null)::text||':'||note, '|' order by start_time),'') from shift_registrations where user_id='${id(n)}' and work_date='${D[offset]}'`)
  const reasons = (result) => result.skipped.map((item) => item.reason)

  for (const offset of [-1, 0, 1, 2]) plan(3, offset, seg('14:00', '22:00'))
  plan(3, 3, seg('06:30', '14:30'), seg('18:00', '22:00')); plan(3, 4); plan(4, 1, seg('08:00', '12:00', 'b')); plan(5, 1, seg('08:00', '12:00'))
  for (const n of [2, 3]) assert.throws(() => send(n, [3, 1]), /Chỉ Admin/)
  assert.throws(() => run(`set role anon; select admin_send_work_schedule('[]')`), /permission denied/)
  reg(3, 2, '09:00', '17:00')
  const attended = reg(3, 0, '09:00', '17:00'); run(`insert into attendance_records(shift_registration_id) values ('${attended}')`)

  let result = send(1, [3, -1, true], [3, 0, true], [3, 1], [3, 1], [3, 2], [3, 3], [3, 4, true], [4, 1], [5, 1])
  assert.deepEqual([result.sent, result.replaced, result.same], [3, 0, 0])
  assert.deepEqual(reasons(result).sort(), ['attended', 'different', 'inactive', 'no_plan', 'past'])
  assert.equal(regs(3, 1), '14:00-22:00@a:true:', 'Known shift is linked')
  assert.equal(regs(3, 3), '06:30-14:30@a:false:Ca tùy chỉnh|18:00-22:00@a:false:Ca bổ sung trong ngày')
  assert.equal(regs(4, 1), '08:00-12:00@b:false:Ca tùy chỉnh', 'Roaming staff may work elsewhere')
  assert.equal(regs(3, 2), '09:00-17:00@a:false:', 'A different registration is kept until confirmed')
  assert.equal(regs(3, -1), ''); assert.equal(regs(3, 0), '09:00-17:00@a:false:')
  assert.equal(run('select count(*) from attendance_records'), '1')

  result = send(1, [3, 1], [3, 2, true], [3, 3])
  assert.deepEqual([result.sent, result.replaced, result.same, result.skipped.length], [0, 1, 2, 0])
  assert.equal(regs(3, 2), '14:00-22:00@a:true:')
  assert.equal(run("select count(*) from control_audit_entries where before_value like '%09:00%'"), '1', 'What was replaced is on record')
  plan(3, 1, seg('08:00', '12:00', 'b'))
  assert.deepEqual(reasons(send(1, [3, 1, true])), ['branch'])
  assert.equal(regs(3, 1), '14:00-22:00@a:true:')
  console.log('SEND_WORK_SCHEDULE_OK')
} finally {
  execFileSync(`${bin}pg_ctl.exe`, ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' })
}
