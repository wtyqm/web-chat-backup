$ErrorActionPreference='Stop'
$base=(Resolve-Path '../.codex_tmp/20261216-web-chat-backup').Path
$keys=@('HKCU:\Software\Google\Chrome\NativeMessagingHosts\cn.agenttools.webchat','HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\cn.agenttools.webchat')
foreach($key in $keys){if(Test-Path -LiteralPath $key){throw 'Existing installation'}}
$env:LOCALAPPDATA=Join-Path $base ('lifecycle-'+[guid]::NewGuid().ToString('N'))
$dest=Join-Path $env:LOCALAPPDATA 'WebChatBackup'
try{
 & ./dist/Setup.ps1 -Mode Install
 [IO.File]::WriteAllText((Join-Path $dest 'data/config.json'),'{"account":"local-only","profile":"dummy"}')
 & ./dist/app/node.exe --no-warnings tests/restart.mjs
 if($LASTEXITCODE){throw 'Restart failed'}
 Start-Sleep -Milliseconds 1200
 & ./dist/Setup.ps1 -Mode Remove
 if(Test-Path (Join-Path $dest app)){throw 'App left behind'}
 foreach($key in $keys){if(Test-Path -LiteralPath $key){throw 'Registry left behind'}}
 if(!(Test-Path (Join-Path $dest 'data/config.json'))){throw 'Queue not retained'}
 Write-Host 'Removal and data retention OK'
}finally{
 foreach($key in $keys){
  if((Test-Path -LiteralPath $key) -and (Get-Item -LiteralPath $key).GetValue('') -eq (Join-Path $dest 'app/host.json')){Remove-Item -LiteralPath $key -Force}
 }
 $actual=(Resolve-Path -LiteralPath $env:LOCALAPPDATA).Path
 if($actual.StartsWith($base+'\lifecycle-') -and ([IO.Path]::GetFileName($actual) -match '^lifecycle-[a-f0-9]{32}$')){
  Remove-Item -LiteralPath $actual -Force -Recurse -ErrorAction Continue
 }
}
