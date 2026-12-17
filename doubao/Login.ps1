$ErrorActionPreference = 'Stop'
$chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
$root = Join-Path $env:LOCALAPPDATA 'WebChatBackup-Doubao'
$profile = Join-Path $root 'browser'
if (!(Test-Path -LiteralPath $chrome)) {throw 'Chrome is required'}
New-Item -ItemType Directory -Force -Path $profile | Out-Null
Start-Process -FilePath $chrome -ArgumentList @("--user-data-dir=""$profile""",'--no-first-run','--no-default-browser-check','--disable-sync','--disable-background-mode','--new-window','https://www.doubao.com/chat/') -WindowStyle Normal
