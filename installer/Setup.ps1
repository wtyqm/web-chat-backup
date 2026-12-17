[CmdletBinding()]
param([ValidateSet('Install','Authorize','Remove','Check')][string]$Mode='Install')
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'WebChatBackup'
$bin=Join-Path $root 'app'
$data=Join-Path $root 'data'
$keys=@('HKCU:\Software\Google\Chrome\NativeMessagingHosts\cn.agenttools.webchat','HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\cn.agenttools.webchat')
$manifest=Join-Path $bin 'host.json'
if($Mode -eq 'Remove'){
 foreach($key in $keys){
  if((Test-Path -LiteralPath $key) -and ((Get-Item -LiteralPath $key).GetValue('') -eq $manifest)){Remove-Item -LiteralPath $key -Force}
 }
 if(Test-Path -LiteralPath $bin){
  $actual=(Resolve-Path -LiteralPath $bin).Path
  if($actual -ne [IO.Path]::GetFullPath($bin) -or !(Test-Path (Join-Path $bin 'host.json')) -or (Get-Item $bin).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)){throw '安装位置未通过核对'}
  if(Get-Process -Name Host -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq (Join-Path $bin 'Host.exe')}){throw '请先关闭相关浏览器再运行卸载'}
  foreach($attempt in 1..8){
   try{Remove-Item -LiteralPath $actual -Force -Recurse -ErrorAction Stop; break}
   catch{if($attempt -eq 8){throw};Start-Sleep -Milliseconds 500}
  }
 }
 Write-Host '已注销并卸载接收程序。请从浏览器中移除扩展。队列和加密授权仍保留在' $data
 return
}
if($Mode -eq 'Install'){
 $null=New-Item -ItemType Directory -Force -Path $bin,$data
 if((Test-Path -LiteralPath (Join-Path $bin 'main.cjs')) -and (Get-Process -Name Host -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq (Join-Path $bin 'Host.exe')})){throw '请先退出浏览器再升级接收程序'}
 Copy-Item -Path (Join-Path $PSScriptRoot 'app\*') -Destination $bin -Recurse -Force
 $config=@{name='cn.agenttools.webchat';description='Web Chat Backup';path=(Join-Path $bin 'Host.exe');type='stdio';allowed_origins=@('chrome-extension://dphohhljjfgcaonjifnbadnodhkllnlb/')}
 [IO.File]::WriteAllText($manifest,($config|ConvertTo-Json -Depth 3),[Text.UTF8Encoding]::new($false))
 foreach($key in $keys){
  $null=New-Item -Path $key -Force
  Set-Item -LiteralPath $key -Value $manifest
 }
 Write-Host '接收程序已安装。请在 Chrome 或 Edge 扩展管理页开启开发者模式，加载以下文件夹：'
 Write-Host (Join-Path $bin 'extension') -ForegroundColor Green
 Write-Host '首次使用请运行 Authorize.cmd。'
 return
}
if($Mode -eq 'Check'){
 foreach($key in $keys){Write-Host $key ((Get-Item -LiteralPath $key).GetValue('') -eq $manifest)}
 & (Join-Path $bin node.exe) --no-warnings (Join-Path $bin main.cjs) --status
 exit $LASTEXITCODE
}
if(!(Test-Path -LiteralPath $manifest)){throw '请先安装'}
Write-Host '请在每台电脑上为同一个 DeepSeek 账号填写相同代号。切换账号前务必同步完待处理队列。'
$profile=Read-Host 'DeepSeek 账号代号，使用英文字母、数字、短横线或下划线（默认 personal）'
if(!$profile){$profile='personal'}
if($profile -notmatch '^[a-zA-Z0-9_-]{1,40}$'){throw '代号格式错误'}
$existing=Join-Path $HOME '.config\yinxiang-skill\token'
$secure=$null
if((Test-Path $existing) -and (Read-Host '发现本机印象笔记授权。是否为独立工具复制一份加密授权？输入 Y 使用') -eq 'Y'){
 $secure=ConvertTo-SecureString ([IO.File]::ReadAllText($existing).Trim()) -AsPlainText -Force
}
if(!$secure){
 Write-Host '印象笔记授权地址 https://app.yinxiang.com/third/skills-oauth/'
 $secure=Read-Host '粘贴印象笔记授权 Token（隐藏输入）' -AsSecureString
}
$pending=Join-Path $data 'pending.dpapi'
try{
 [IO.File]::WriteAllText($pending,($secure|ConvertFrom-SecureString))
 & (Join-Path $bin node.exe) --no-warnings (Join-Path $bin main.cjs) --auth $profile
 if($LASTEXITCODE){throw '未能验证授权'}
 Write-Host '请重新加载扩展并打开自动备份。'
}finally{if(Test-Path -LiteralPath $pending){Remove-Item -LiteralPath $pending -Force}}
