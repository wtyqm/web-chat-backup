param([Parameter(Mandatory)][ValidateSet('Install','Login','Enable','Pause','Status','Sync','Verify','RemoveTask','First')][string]$Mode)
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'WebChatBackup-Doubao'
$app=Join-Path $root 'app'
$node=Join-Path $app 'node.exe'
$worker=Join-Path $app 'worker.cjs'
$name='WebChatBackup-Doubao'
$timer=Join-Path $app 'DoubaoTimer.exe'
$flag=Join-Path $root 'enabled'
$link=Join-Path ([Environment]::GetFolderPath('Startup')) "$name.lnk"
$live=Get-Process -Name 'DoubaoTimer' -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $timer}
if($Mode -eq 'Install'){
 if(!(Test-Path -LiteralPath "$env:LOCALAPPDATA\WebChatBackup\data\auth.dpapi")){throw '请先配置 Web Chat Backup 印象笔记授权'}
 if(!(Test-Path -LiteralPath "$env:ProgramFiles\Google\Chrome\Application\chrome.exe")){throw '请先安装 Google Chrome'}
 if($live){throw '请等待豆包任务完成'}
 New-Item -ItemType Directory -Force -Path $app|Out-Null
 Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'app') | ForEach-Object {Copy-Item -LiteralPath $_.FullName -Destination $app -Recurse -Force}
 Copy-Item -LiteralPath $PSCommandPath -Destination (Join-Path $root 'Setup.ps1') -Force
 foreach($f in 'Login','Enable','Pause','Sync','Status','Verify','RemoveTask'){
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot "$f.cmd") -Destination $root -Force
 }
 Write-Output "已安装在 $root"
 exit
}
if($Mode -eq 'Login'){& (Join-Path $app 'Login.ps1');exit}
if($Mode -eq 'Status'){
 [PSCustomObject]@{Enabled=Test-Path -LiteralPath $flag;Startup=Test-Path -LiteralPath $link;TimerPID=$live.Id}|Format-List
 if(Test-Path -LiteralPath "$root\timer.txt"){Get-Content -LiteralPath "$root\timer.txt"}
 & $node --no-warnings $worker --status
 exit
}
if($Mode -in 'Pause','RemoveTask'){
 if(Test-Path -LiteralPath $flag){Remove-Item -LiteralPath $flag}
 if($Mode -eq 'RemoveTask' -and (Test-Path -LiteralPath $link)){
  $item=(New-Object -ComObject WScript.Shell).CreateShortcut($link)
  if($item.TargetPath -ne $timer){throw '启动项路径不符'}
  Remove-Item -LiteralPath $link
 }
 Write-Output '已停止后续轮询。正在执行的同步会正常完成。'
 exit
}
if($Mode -eq 'Enable'){
 $statusPath=Join-Path $root 'status.json'
 $before=$null
 if(Test-Path -LiteralPath $statusPath){$before=Get-Content -LiteralPath $statusPath -Raw|ConvertFrom-Json}
 if(!$before.confirmed -and !$live){
  & $node --no-warnings $worker --first
  if($LASTEXITCODE -ne 0){throw '首次验证失败，请检查登录和授权'}
  $before=Get-Content -LiteralPath $statusPath -Raw|ConvertFrom-Json
  if(!$before.confirmed){throw '尚未验证首条备份'}
 }
 if(!(Test-Path -LiteralPath $timer)){throw '请更新独立同步程序'}
 $item=(New-Object -ComObject WScript.Shell).CreateShortcut($link)
 if((Test-Path -LiteralPath $link) -and $item.TargetPath -ne $timer){throw '同名启动项已被占用'}
 $item.TargetPath=$timer
 $item.WorkingDirectory=$app
 $item.Description='Web Chat Backup - Doubao (daily 22:00 UTC+8)'
 $item.Save()
 Set-Content -LiteralPath $flag -Value '22:00'
 if(!$live){Start-Process -FilePath $timer -WindowStyle Hidden -WorkingDirectory $app}
 Write-Output '已启用每天北京时间 22:00 同步。'
 exit
}
$op=@{First='--first';Sync='--run';Verify='--verify'}[$Mode]
& $node --no-warnings $worker $op
$result=$LASTEXITCODE
if($result -ne 0 -and $Mode -eq 'Sync'){
 $status=Get-Content -LiteralPath (Join-Path $root 'status.json') -Raw | ConvertFrom-Json
 if($status.state -in 'login-needed','account-changed','identity-missing'){
  $notice=Join-Path $root 'last-notice'
  if(!(Test-Path -LiteralPath $notice) -or (Get-Item $notice).LastWriteTime -lt (Get-Date).AddHours(-12)){
   Set-Content -LiteralPath $notice -Value $status.state
   $null=(New-Object -ComObject WScript.Shell).Popup("请打开 $root\Login.cmd 登录原豆包账号，然后关闭独立浏览器。",30,'豆包备份暂停',48)
  }
 }
}
exit $result
