$ErrorActionPreference = 'Stop'
$pgBin = 'C:/Program Files/PostgreSQL/17/bin'
$testRoot = Join-Path $env:TEMP ('gustino-bill-qa-' + [guid]::NewGuid().ToString('N'))
$clusterPath = Join-Path $testRoot 'cluster'
$logPath = Join-Path $testRoot 'postgres.log'
$fixturePath = Join-Path $testRoot 'fixture.sql'
$port = Get-Random -Minimum 55000 -Maximum 59000
$started = $false
New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
  & "$pgBin/initdb.exe" -D $clusterPath -U qa_kpi -A trust --no-locale -E UTF8 *> (Join-Path $testRoot 'init.log')
  if ($LASTEXITCODE -ne 0) { throw 'Isolated PostgreSQL init failed.' }
  $startup = Start-Process -FilePath "$pgBin/pg_ctl.exe" -ArgumentList @('-D', "`"$clusterPath`"", '-l', "`"$logPath`"", '-o', "`"-h 127.0.0.1 -p $port`"", '-w', 'start') -WindowStyle Hidden -PassThru
  if (-not $startup.WaitForExit(30000) -or $startup.ExitCode -ne 0) { throw 'Isolated PostgreSQL startup failed.' }
  $started = $true
  @'
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema public, auth to authenticated, anon;
create table public.branches(id text primary key);
insert into public.branches values ('a'),('b'),('lotte-2310'),('gold-coast'),('lotte-vt');
create table public.profiles(id uuid primary key, role text, active boolean);
grant select on public.profiles to authenticated;
insert into public.profiles values
('00000000-0000-0000-0000-000000000001','admin',true),
('00000000-0000-0000-0000-000000000002','staff',true),
('00000000-0000-0000-0000-000000000003','admin',false),
('00000000-0000-0000-0000-000000000004','staff',true);
create table public.sales_receipts(id uuid primary key, branch_id text, business_date date, seller_id uuid, total_amount numeric);
create table public.sales_receipt_items(receipt_id uuid references public.sales_receipts(id) on delete cascade, product_id text, product_name text, quantity numeric, unit_price numeric);
alter table public.sales_receipts enable row level security;
grant select on public.sales_receipts to authenticated;
create policy own_receipts on public.sales_receipts for select to authenticated using (seller_id = auth.uid());
'@ | Set-Content $fixturePath -Encoding utf8
  $connection = @('-X','-h','127.0.0.1','-p',"$port",'-U','qa_kpi','-d','postgres','-v','ON_ERROR_STOP=1')
  foreach ($file in @($fixturePath, 'supabase/migrations/20261209000200_branch_bill_commissions.sql', 'supabase/migrations/20261209000200_branch_bill_commissions.sql', 'supabase/migrations/20261226000100_chestnut_bag_commissions.sql', 'supabase/migrations/20261226000100_chestnut_bag_commissions.sql', 'supabase/migrations/20270101000100_bill_target_carry_over.sql', 'supabase/migrations/20270101000100_bill_target_carry_over.sql', 'scripts/test-bill-commission-security.sql')) {
    & "$pgBin/psql.exe" @connection -f $file
    if ($LASTEXITCODE -ne 0) { throw "KPI PostgreSQL check failed: $file" }
  }
  Write-Output 'BILL_COMMISSION_POSTGRES_OK'
} finally {
  if ($started) {
    $shutdown = Start-Process -FilePath "$pgBin/pg_ctl.exe" -ArgumentList @('-D', "`"$clusterPath`"", '-m', 'fast', '-w', 'stop') -WindowStyle Hidden -PassThru
    if (-not $shutdown.WaitForExit(30000) -or $shutdown.ExitCode -ne 0) { Write-Warning "Stop failed: $clusterPath" }
  }
}
