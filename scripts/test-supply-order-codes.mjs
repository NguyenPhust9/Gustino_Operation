// Isolated throwaway PostgreSQL. Never touches production.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const bin = 'C:/Program Files/PostgreSQL/17/bin/'
const root = mkdtempSync(join(tmpdir(), 'gustino-order-code-'))
const data = join(root, 'cluster'), port = String(55000 + Math.floor(Math.random() * 4000))
const conn = ['-X', '-qAt', '-h', '127.0.0.1', '-p', port, '-U', 'qa', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']
const psql = (...args) => execFileSync(`${bin}psql.exe`, [...conn, ...args], { encoding: 'utf8', env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }).trim()
execFileSync(`${bin}initdb.exe`, ['-D', data, '-U', 'qa', '-A', 'trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' })
execFileSync(`${bin}pg_ctl.exe`, ['-D', data, '-l', join(root, 'log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start'], { stdio: 'ignore' })
try {
  const fixture = join(root, 'fixture.sql')
  writeFileSync(fixture, `create role anon; create role authenticated;
create table public.supply_requests(id uuid primary key default gen_random_uuid(), branch_id text not null, product_name text not null, requested_by uuid, created_at timestamptz not null default now(), requested_delivery_date date, requested_delivery_period text);
grant all on public.supply_requests to authenticated;
insert into public.supply_requests(branch_id,product_name,created_at) values
('a','old1','2026-12-28 02:00+00'),('a','old2','2026-12-28 02:00+00'),('b','late','2026-12-28 18:00+00'),('a','today','2026-12-29 04:41+00');`)
  const migration = 'supabase/migrations/20261229000100_supply_order_codes.sql'
  psql('-f', fixture)
  psql('-f', migration)
  psql('-f', migration) // running it twice changes nothing
  psql('-f', 'scripts/test-supply-order-codes.sql')
  // Many people ordering at the same moment never share or skip a number.
  await Promise.all(Array.from({ length: 12 }, (_, i) => new Promise((resolve, reject) => {
    const child = spawn(`${bin}psql.exe`, [...conn, '-c', `insert into supply_requests(branch_id,product_name,created_at) select 'p${i}','p','2027-01-01 03:00+00'::timestamptz + (g||' s')::interval from generate_series(1,10) g`])
    child.on('exit', (code) => code ? reject(new Error(`insert ${i}: ${code}`)) : resolve())
  })))
  assert.equal(psql('-c', "select count(*)||','||count(distinct order_code)||','||max(order_code) from supply_requests where product_name='p'"), '120,120,01012027-120')
  console.log('SUPPLY_ORDER_CODES_OK')
} finally {
  execFileSync(`${bin}pg_ctl.exe`, ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' })
}
