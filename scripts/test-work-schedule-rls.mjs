// Isolated throwaway PostgreSQL: only an admin can read or write the planned roster and its wages.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const bin = 'C:/Program Files/PostgreSQL/17/bin/'
const root = mkdtempSync(join(tmpdir(), 'gustino-roster-'))
const data = join(root, 'cluster'), port = String(58000 + Math.floor(Math.random() * 900))
const run = (sql) => {
  const file = join(root, 'q.sql'); writeFileSync(file, sql)
  return execFileSync(`${bin}psql.exe`, ['-X', '-qAt', '-h', '127.0.0.1', '-p', port, '-U', 'qa', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }).trim()
}
execFileSync(`${bin}initdb.exe`, ['-D', data, '-U', 'qa', '-A', 'trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' })
execFileSync(`${bin}pg_ctl.exe`, ['-D', data, '-l', join(root, 'log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start'], { stdio: 'ignore' })
try {
  const id = (n) => `00000000-0000-0000-0000-00000000000${n}`
  run(`create role anon; create role authenticated;
create type public.app_role as enum ('admin','manager','supmt','shift_leader','staff');
create table public.profiles(id uuid primary key, role public.app_role);
insert into public.profiles values ('${id(1)}','admin'),('${id(2)}','manager'),('${id(3)}','supmt'),('${id(4)}','shift_leader'),('${id(5)}','staff');
create function public.current_profile() returns public.profiles language sql stable security definer as $$ select * from public.profiles where id = nullif(current_setting('qa.uid', true), '')::uuid $$;
alter default privileges in schema public grant all on tables to anon, authenticated;`)
  const migration = readFileSync(new URL('../supabase/migrations/20261230000100_admin_work_schedule.sql', import.meta.url), 'utf8')
  for (let i = 0; i < 2; i++) { run(migration); run(readFileSync(new URL('../supabase/migrations/20261230000300_work_schedule_hours_per_day.sql', import.meta.url), 'utf8')) }
  const as = (n, sql) => run(`set role authenticated; set qa.uid = '${id(n)}'; ${sql}`)
  const plan = (extra = '') => `insert into work_schedule_entries(employee_id,work_date,segments) values ('${id(5)}','2027-01-01','[{"start":"06:30","end":"14:30","branchId":"dd"}]') ${extra};`
  as(1, plan())
  as(1, plan('on conflict (employee_id,work_date) do update set note = $$x$$'))
  as(1, "insert into work_schedule_wages(scope,period,hourly_rate) values ('part_time','2027-01',22000)")
  assert.equal(as(1, `select count(*) from work_schedule_entries where segments @> '[{"branchId":"dd"}]'`), '1')
  for (const n of [2, 3, 4, 5]) {
    assert.equal(as(n, 'select (select count(*) from work_schedule_entries) + (select count(*) from work_schedule_wages)'), '0', `role ${n} sees nothing`)
    assert.throws(() => as(n, plan().replace('01-01', '01-02')), /row-level security/)
    assert.throws(() => as(n, "insert into work_schedule_wages(scope,period) values ('leader','2027-01')"), /row-level security/)
    as(n, 'delete from work_schedule_entries; delete from work_schedule_wages')
  }
  assert.throws(() => run('set role anon; select * from work_schedule_wages'), /permission denied/)
  assert.throws(() => run('set role anon; select * from work_schedule_entries'), /permission denied/)
  assert.throws(() => as(1, `insert into work_schedule_entries(employee_id,work_date) values ('${id(5)}','2027-01-03')`), /check constraint/)
  assert.throws(() => as(1, `insert into work_schedule_entries(employee_id,work_date,status,extra_hours) values ('${id(5)}','2027-01-03','OFF',1)`), /check constraint/)
  as(1, `insert into work_schedule_entries(employee_id,work_date,status) values ('${id(5)}','2027-01-03','OFF')`)
  assert.equal(run('select (select count(*) from work_schedule_entries) || $$,$$ || (select count(*) from work_schedule_wages)'), '2,1')
  console.log('WORK_SCHEDULE_RLS_OK')
} finally {
  execFileSync(`${bin}pg_ctl.exe`, ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' })
}
