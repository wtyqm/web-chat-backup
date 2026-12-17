param([ValidateSet('chromium','chrome','edge')][string]$Browser='chromium')
$ErrorActionPreference='Stop'
$base=(Resolve-Path '../.codex_tmp/20261216-web-chat-backup').Path
$keys=@('HKCU:\Software\Google\Chrome\NativeMessagingHosts\cn.agenttools.webchat','HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\cn.agenttools.webchat')
foreach($key in $keys){if(Test-Path -LiteralPath $key){throw 'Refusing to replace existing registration'}}
$env:LOCALAPPDATA=Join-Path $base ('smoke-'+[guid]::NewGuid().ToString('N'))
$env:WCB_CHROME=@{chromium="$HOME/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe";chrome='C:/Program Files/Google/Chrome/Application/chrome.exe';edge='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'}[$Browser]
$dest=Join-Path $env:LOCALAPPDATA 'WebChatBackup'
try{
 & ./dist/Setup.ps1 -Mode Install
 $pending=Join-Path $dest 'data/pending.dpapi'
 $sec=ConvertTo-SecureString ([IO.File]::ReadAllText((Join-Path $HOME '.config/yinxiang-skill/token')).Trim()) -AsPlainText -Force
 [IO.File]::WriteAllText($pending,($sec|ConvertFrom-SecureString))
 & ./dist/app/node.exe --no-warnings ./dist/app/main.cjs --auth webchat-qa
 if($LASTEXITCODE){throw 'Auth failed'}
 & ./dist/Setup.ps1 -Mode Install
 & ./dist/app/node.exe tests/desktop.mjs $Browser
 if($LASTEXITCODE){throw 'Browser test failed'}
}finally{
 foreach($key in $keys){
  if((Test-Path -LiteralPath $key) -and (Get-Item -LiteralPath $key).GetValue('') -eq (Join-Path $dest 'app/host.json')){Remove-Item -LiteralPath $key -Force}
 }
 $actual=(Resolve-Path -LiteralPath $env:LOCALAPPDATA).Path
 if($actual.StartsWith($base+'\smoke-') -and ([IO.Path]::GetFileName($actual) -match '^smoke-[a-f0-9]{32}$')){
  Remove-Item -LiteralPath $actual -Force -Recurse
 }
}
