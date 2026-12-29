// Isolated throwaway PostgreSQL with pg_net and Vault stubbed. Sends nothing anywhere.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const bin = 'C:/Program Files/PostgreSQL/17/bin/'
const root = mkdtempSync(join(tmpdir(), 'gustino-order-n8n-'))
const data = join(root, 'cluster'), port = String(59000 + Math.floor(Math.random() * 1000))
const run = (sql) => {
  const file = join(root, 'q.sql'); writeFileSync(file, sql)
  return execFileSync(`${bin}psql.exe`, ['-X', '-qAt', '-h', '127.0.0.1', '-p', port, '-U', 'qa', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }).trim()
}
const migration = (name) => readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8').replace('create extension if not exists pg_net;', '')
execFileSync(`${bin}initdb.exe`, ['-D', data, '-U', 'qa', '-A', 'trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' })
execFileSync(`${bin}pg_ctl.exe`, ['-D', data, '-l', join(root, 'log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start'], { stdio: 'ignore' })
try {
  run(`create role anon; create role authenticated; create schema net; create schema vault;
create table vault.decrypted_secrets(name text, decrypted_secret text);
create table net.sent(id bigserial, url text, body jsonb, headers jsonb);
create function net.http_post(url text, body jsonb, params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000) returns bigint language plpgsql as $$ begin
  if url = 'broken' then raise exception 'down'; end if; insert into net.sent(url,body,headers) values (url,body,headers); return 1; end $$;
create table public.branches(id text primary key, name text); insert into public.branches values ('157','157 đường số 1'),('vt','Vũng Tàu');
create table public.supply_requests(id uuid primary key default gen_random_uuid(), branch_id text not null, product_name text not null, quantity numeric(14,3) not null default 1, unit text not null default 'kg', note text not null default '', requested_by uuid, requested_by_name text not null default '', status text not null default 'pending', created_at timestamptz not null default now(), requested_delivery_date date, requested_delivery_period text);
grant all on public.supply_requests to authenticated;`)
  run(migration('20261229000100_supply_order_codes.sql'))
  for (let i = 0; i < 2; i++) run(migration('20261229000200_supply_order_n8n_webhook.sql'))
  const insert = `set role authenticated; insert into supply_requests(branch_id,product_name,quantity,note,requested_by_name,created_at,requested_delivery_date,requested_delivery_period) values
('157','Hạt dẻ rang',3,'loại "to"','Admin','2026-12-29 18:00+00','2026-12-31','noon'),('157','Giấy nến',2.5,'','Admin','2026-12-29 18:00+00','2026-12-31','noon'),('vt','Chuối',1,'','Admin','2026-12-29 18:00+00',null,null);`
  const sent = () => JSON.parse(run("select coalesce(jsonb_agg(to_jsonb(s) order by id),'[]') from net.sent s"))
  run(insert)
  assert.equal(sent().length, 0, 'Silent until the address and key are set')
  run("delete from supply_requests; insert into vault.decrypted_secrets values ('n8n_order_webhook_url','https://qa.invalid/x'),('n8n_order_webhook_token','k')")
  run(insert)
  const rows = sent()
  assert.equal(rows.length, 2, 'One call per order, not per item')
  assert.deepEqual(rows[0].headers, { 'Content-Type': 'application/json', 'x-gustino-order-token': 'k' })
  const { code, ...body } = rows[0].body
  assert.match(code, /^30122026-\d{3}$/)
  assert.deepEqual(body, { event: 'order.created', branchId: '157', branch: '157 đường số 1', orderedBy: 'Admin', orderedAt: '2026-12-30T01:00:00+07:00', deliveryDate: '2026-12-31', deliveryPeriod: 'Trưa',
    items: [{ name: 'Giấy nến', quantity: 2.5, unit: 'kg', note: '' }, { name: 'Hạt dẻ rang', quantity: 3, unit: 'kg', note: 'loại "to"' }] })
  assert.deepEqual([rows[1].body.branch, rows[1].body.deliveryDate, rows[1].body.deliveryPeriod], ['Vũng Tàu', '', ''])
  run("update supply_requests set status='acknowledged'; begin; insert into supply_requests(branch_id,product_name) values ('vt','undo'); rollback;")
  assert.equal(sent().length, 2, 'Status changes and undone orders send nothing')
  run("update vault.decrypted_secrets set decrypted_secret='broken' where name='n8n_order_webhook_url'; set role authenticated; insert into supply_requests(branch_id,product_name) values ('vt','still saved')")
  assert.equal(run("select count(*) from supply_requests where product_name='still saved'"), '1', 'A failing hook never blocks an order')
  console.log('SUPPLY_ORDER_N8N_OK')
} finally {
  execFileSync(`${bin}pg_ctl.exe`, ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' })
}
