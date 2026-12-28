param([Parameter(Mandatory)][ValidateSet('Install','Login','Enable','Pause','Status','Sync','Verify','RemoveTask','First','Daily','ScheduledSync')][string]$Mode)
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'WebChatBackup-Doubao'
$app=Join-Path $root 'app'
$node=Join-Path $app 'node.exe'
$worker=Join-Path $app 'worker.cjs'
$name='WebChatBackup-Doubao'
$timer=Join-Path $app 'DoubaoTimer.exe'
$watchdog=Join-Path $app 'DoubaoWatchdog.exe'
$flag=Join-Path $root 'enabled'
$link=Join-Path ([Environment]::GetFolderPath('Startup')) "$name.lnk"
function Get-DoubaoProcess([string]$program){
 $paths=@(Join-Path $app "$program.exe")
 $target=(Get-Item -LiteralPath $root -ErrorAction SilentlyContinue).Target
 if($target){$paths+=Join-Path (@($target)[0]) "app\$program.exe"}
 Get-Process -Name $program -ErrorAction SilentlyContinue | Where-Object {$_.Path -in $paths}
}
function Invoke-Daily([datetime]$now){
 if(!(Test-Path -LiteralPath $flag)){return}
 $mutex=New-Object Threading.Mutex($false,'Local\WebChatBackup-Doubao-Timer')
 try {
  try {$held=$mutex.WaitOne(0)} catch [Threading.AbandonedMutexException] {$held=$true}
  if(!$held){return}
  $date=$now.ToString('yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)
  $marker=Join-Path $root 'last-daily.txt'
  $log=Join-Path $root 'daily.log'
  if($now.Hour -ne 22 -or $now.Minute -ne 0){
   Add-Content -LiteralPath $log -Value "$($now.ToString('s')) outside-window"
   return
  }
  if(Test-Path -LiteralPath $marker){
   $last=[datetime]::ParseExact((Get-Content -LiteralPath $marker -Raw).Trim(),'yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)
   if($last -ge $now.Date){return}
  }
  if(!(Test-Path -LiteralPath $flag)){return}
  Set-Content -LiteralPath $marker -Value $date -Encoding Ascii
  Add-Content -LiteralPath $log -Value "$date dispatched"
  & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$root\Setup.ps1" -Mode ScheduledSync
  Add-Content -LiteralPath $log -Value "$date result=$LASTEXITCODE"
 } finally {
  if($held){$mutex.ReleaseMutex()}
  $mutex.Dispose()
 }
}
if($Mode -eq 'Daily'){
 Invoke-Daily ([TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([datetime]::UtcNow,'China Standard Time'))
 exit
}
$live=Get-DoubaoProcess 'DoubaoTimer'
$guard=Get-DoubaoProcess 'DoubaoWatchdog'
if($Mode -eq 'Install'){
 if(!(Test-Path -LiteralPath "$env:LOCALAPPDATA\WebChatBackup\data\auth.dpapi")){throw '请先配置 Web Chat Backup 印象笔记授权'}
 if(!(Test-Path -LiteralPath "$env:ProgramFiles\Google\Chrome\Application\chrome.exe")){throw '请先安装 Google Chrome'}
 if($live -or $guard){throw '请先暂停并等待豆包计时器和看护进程退出'}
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
if($Mode -in 'Status','Pause','RemoveTask','Enable'){
 $daily=Join-Path $root 'daily.lnk'
 $exe="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
 # Let the logged-in desktop launch Chrome with its normal token.
 $escaped=$daily.Replace("'","''")
 $arguments="-NoProfile -NonInteractive -WindowStyle Hidden -Command `"`$ErrorActionPreference='Stop'; `$null=[Diagnostics.Process]::Start('$env:SystemRoot\explorer.exe','$escaped')`""
 $task=Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $name
 if($task -and ($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $exe -or $task.Actions[0].Arguments -cne $arguments)){throw '同名计划任务已被占用'}
 $startup=Test-Path -LiteralPath $link
 if($startup){
  $item=(New-Object -ComObject WScript.Shell).CreateShortcut($link)
  if($item.TargetPath -notin @($timer,$watchdog) -or $item.Arguments){throw '启动项路径不符'}
 }
}
if($Mode -eq 'Status'){
 if($task){$info=$task | Get-ScheduledTaskInfo}
 [PSCustomObject]@{Enabled=Test-Path -LiteralPath $flag;TaskState=$task.State;NextRun=$info.NextRunTime;LegacyStartup=$startup;WatchdogPID=$guard.Id;TimerPID=$live.Id}|Format-List
 if(Test-Path -LiteralPath "$root\daily.log"){Get-Content -LiteralPath "$root\daily.log" -Tail 3}
 & $node --no-warnings $worker --status
 exit
}
if($Mode -in 'Pause','RemoveTask'){
 if(Test-Path -LiteralPath $flag){Remove-Item -LiteralPath $flag}
 if($startup){Remove-Item -LiteralPath $link}
 if($task -and $Mode -eq 'Pause'){$task | Disable-ScheduledTask | Out-Null}
 if($task -and $Mode -eq 'RemoveTask'){$task | Unregister-ScheduledTask -Confirm:$false}
 Write-Output '已停止后续自动同步。正在执行的同步会正常完成。'
 exit
}

if($Mode -eq 'Enable'){
 $statusPath=Join-Path $root 'status.json'
 $before=$null
 if(Test-Path -LiteralPath $statusPath){$before=Get-Content -LiteralPath $statusPath -Raw|ConvertFrom-Json}
 if($guard -or $live){throw '请先暂停并等待旧进程退出'}
 if(!$before.confirmed){
  & $node --no-warnings $worker --first
  if($LASTEXITCODE -ne 0){throw '首次验证失败，请检查登录和授权'}
  $before=Get-Content -LiteralPath $statusPath -Raw|ConvertFrom-Json
  if(!$before.confirmed){throw '尚未验证首条备份'}
 }
 $entry=(New-Object -ComObject WScript.Shell).CreateShortcut($daily)
 if((Test-Path -LiteralPath $daily) -and $entry.TargetPath -ne $exe){throw '同名快捷方式已被占用'}
 $entry.TargetPath=$exe
 $entry.Arguments="-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$root\Setup.ps1`" -Mode Daily"
 $entry.WorkingDirectory=$root
 $entry.WindowStyle=7
 $entry.Save()
 if(!$task){
  $trigger=New-ScheduledTaskTrigger -Daily -At '22:00'
  $trigger.StartBoundary='2025-01-01T22:00:00+08:00'
  $action=New-ScheduledTaskAction -Execute $exe -Argument $arguments
  $principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
  $settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $name -TaskPath '\' -Trigger $trigger -Action $action -Principal $principal -Settings $settings | Out-Null
 } elseif($task.State -eq 'Disabled'){
  $task | Enable-ScheduledTask | Out-Null
 }
 $check=Get-ScheduledTask -TaskPath '\' -TaskName $name
 if($check.State -notin 'Ready','Running' -or !($check | Get-ScheduledTaskInfo).NextRunTime){throw '未确认计划任务启用'}
 Set-Content -LiteralPath $flag -Value '22:00'
 if($startup){Remove-Item -LiteralPath $link}
 Write-Output '已启用每天北京时间 22:00 同步。'
 exit
}
$op=@{First='--first';Sync='--run';ScheduledSync='--daily';Verify='--verify'}[$Mode]
& $node --no-warnings $worker $op
$result=$LASTEXITCODE
if($result -ne 0 -and $Mode -in 'Sync','ScheduledSync'){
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
