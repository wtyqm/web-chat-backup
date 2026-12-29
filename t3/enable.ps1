param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $Destination).ProviderPath
if($root.Contains("'") -or $root.Contains('"') -or !(Test-Path -LiteralPath (Join-Path $root 'ledger.sqlite'))){throw 'Invalid installation'}
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$name='WebChatBackup-T3'
$ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

$argsText='-NoProfile -WindowStyle Hidden -Command "Set-Location -LiteralPath '''+$root+''';if($?){.\node.exe .\watch.cjs}"'
$value='"'+$ps+'" '+$argsText
if($value.Length -gt 260){throw 'Startup path too long'}
$prior=(Get-Item -LiteralPath $key).GetValue($name)
if($prior -and $prior -ne $value){throw 'Startup entry already exists'}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'watch.cjs') -Destination $root
New-ItemProperty -LiteralPath $key -Name $name -Value $value -PropertyType String -Force | Out-Null
Start-Process -FilePath $ps -ArgumentList $argsText -WorkingDirectory $root -WindowStyle Hidden
