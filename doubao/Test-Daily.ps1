# Run the shipping gate against a disposable worker, without registering a task.
$ErrorActionPreference='Stop'
$root=Join-Path $PSScriptRoot "../.codex_tmp/20261228-scheduler/test-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $root -Force | Out-Null
$flag=Join-Path $root 'enabled'
$source=Get-Content "$PSScriptRoot/Setup.ps1" -Raw -Encoding UTF8
$ast=[scriptblock]::Create($source).Ast
$gate=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-Daily'},$true)
. ([scriptblock]::Create($gate.Extent.Text.Replace('Local\WebChatBackup-Doubao-Timer',"Local\test-$([guid]::NewGuid())")))
Set-Content "$root/Setup.ps1" 'param($Mode);if($Mode -ne "ScheduledSync"){exit 9};Add-Content "$PSScriptRoot/calls" run;exit 7'
Invoke-Daily ([datetime]'2026-01-01T22:00:00')
Set-Content $flag '22:00'
Invoke-Daily ([datetime]'2026-01-01T21:59:59')
Invoke-Daily ([datetime]'2026-01-01T22:01:00')
if(Test-Path "$root/calls"){throw 'paused or missed dispatch'}
Invoke-Daily ([datetime]'2026-01-02T22:00:00')
Invoke-Daily ([datetime]'2026-01-02T22:00:59')
Invoke-Daily ([datetime]'2026-01-03T22:00:59')
if(@(Get-Content "$root/calls").Count -ne 2 -or @(Select-String -Path "$root/daily.log" -Pattern 'result=7').Count -ne 2 -or (Get-Content "$root/last-daily.txt") -ne '2026-01-03'){throw 'dispatch mismatch'}
'Daily gate passed'
