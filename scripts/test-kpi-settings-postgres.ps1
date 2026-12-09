$ErrorActionPreference = 'Stop'
$pgBin = 'C:/Program Files/PostgreSQL/17/bin'
$testRoot = Join-Path $env:TEMP ('gustino-kpi-qa-' + [guid]::NewGuid().ToString('N'))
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
insert into public.branches values ('a'),('b');
create table public.profiles(id uuid primary key, role text, active boolean);
grant select on public.profiles to authenticated;
insert into public.profiles values
('00000000-0000-0000-0000-000000000001','admin',true),
('00000000-0000-0000-0000-000000000002','staff',true),
('00000000-0000-0000-0000-000000000003','admin',false);
'@ | Set-Content $fixturePath -Encoding utf8
  $connection = @('-X','-h','127.0.0.1','-p',"$port",'-U','qa_kpi','-d','postgres','-v','ON_ERROR_STOP=1')
  foreach ($file in @($fixturePath, 'supabase/migrations/20261209000100_position_kpi_settings.sql', 'supabase/migrations/20261209000100_position_kpi_settings.sql', 'scripts/test-kpi-settings-security.sql')) {
    & "$pgBin/psql.exe" @connection -f $file
    if ($LASTEXITCODE -ne 0) { throw "KPI PostgreSQL check failed: $file" }
  }
  Write-Output 'KPI_SETTINGS_POSTGRES_OK'
} finally {
  if ($started) {
    $shutdown = Start-Process -FilePath "$pgBin/pg_ctl.exe" -ArgumentList @('-D', "`"$clusterPath`"", '-m', 'fast', '-w', 'stop') -WindowStyle Hidden -PassThru
    if (-not $shutdown.WaitForExit(30000) -or $shutdown.ExitCode -ne 0) { Write-Warning "Stop failed: $clusterPath" }
  }
}
