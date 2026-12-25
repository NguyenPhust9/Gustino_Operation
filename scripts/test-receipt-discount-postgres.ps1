$ErrorActionPreference = 'Stop'
$pgBin = 'C:/Program Files/PostgreSQL/17/bin'
$testRoot = Join-Path $env:TEMP ('gustino-discount-qa-' + [guid]::NewGuid().ToString('N'))
$clusterPath = Join-Path $testRoot 'cluster'
$logPath = Join-Path $testRoot 'postgres.log'
$fixturePath = Join-Path $testRoot 'fixture.sql'
$port = Get-Random -Minimum 55000 -Maximum 59000
$started = $false
New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
  & "$pgBin/initdb.exe" -D $clusterPath -U qa_pos -A trust --no-locale -E UTF8 *> (Join-Path $testRoot 'init.log')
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
create table public.branches(id text primary key, active boolean);
insert into public.branches values ('a',true),('b',true);
create table public.profiles(id uuid primary key, role text, active boolean, branch_id text, full_name text);
insert into public.profiles values
('00000000-0000-0000-0000-000000000001','staff',true,'a','Staff'),
('00000000-0000-0000-0000-000000000002','kitchen',true,'a','Kitchen');
create function public.can_manage_branch(text) returns boolean language sql as $$ select false $$;
create table public.products(id text primary key, name text, price numeric(14,2), active boolean, deleted_at timestamptz);
insert into public.products values ('cake','Cake',18000,true,null),('nut','Nut',33000,true,null);
create table public.sales_receipts(id uuid primary key, code text, branch_id text, business_date date,
  seller_id uuid, seller_name text, payment_method text, total_quantity numeric(14,3), total_amount numeric(14,2) check(total_amount>=0),
  customer_paid numeric, change_amount numeric, created_by uuid, created_at timestamptz default now());
create table public.sales_receipt_items(id uuid primary key default gen_random_uuid(), receipt_id uuid references public.sales_receipts(id),
  allocation_id uuid, product_id text, product_name text, quantity numeric(14,3), unit_price numeric(14,2), line_total numeric(14,2), created_at timestamptz default now());
create table public.stock_calls(receipt_id uuid);
create function public.post_pos_receipt_stock(p_id uuid) returns integer language plpgsql as $$
begin
  if current_setting('qa.fail_stock',true) = 'yes' then raise exception 'QA stock failure'; end if;
  insert into public.stock_calls values (p_id);
  return 1;
end $$;
insert into public.sales_receipts(id,code,branch_id,business_date,total_amount,created_by) values
('00000000-0000-0000-0000-000000000100','OLD-1','a',current_date,18000,'00000000-0000-0000-0000-000000000001');
'@ | Set-Content $fixturePath -Encoding utf8
  $connection = @('-X','-h','127.0.0.1','-p',"$port",'-U','qa_pos','-d','postgres','-v','ON_ERROR_STOP=1')
  foreach ($file in @($fixturePath, 'supabase/migrations/20260727_pos_no_payment_server_price.sql', 'supabase/migrations/20261222000100_pos_receipt_discounts.sql', 'supabase/migrations/20261222000100_pos_receipt_discounts.sql', 'scripts/test-receipt-discount.sql')) {
    & "$pgBin/psql.exe" @connection -f $file
    if ($LASTEXITCODE -ne 0) { throw "Discount PostgreSQL check failed: $file" }
  }
  Write-Output 'RECEIPT_DISCOUNT_POSTGRES_OK'
} finally {
  if ($started) {
    $shutdown = Start-Process -FilePath "$pgBin/pg_ctl.exe" -ArgumentList @('-D', "`"$clusterPath`"", '-m', 'fast', '-w', 'stop') -WindowStyle Hidden -PassThru
    if (-not $shutdown.WaitForExit(30000) -or $shutdown.ExitCode -ne 0) { Write-Warning "Stop failed: $clusterPath" }
  }
}
