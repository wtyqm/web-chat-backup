# Run on Windows with an empty temporary directory. No real profile or sync worker is used.
param([Parameter(Mandatory)][string]$TestDirectory)
$ErrorActionPreference='Stop'
$root=(New-Item -ItemType Directory -Path $TestDirectory).FullName
$app=(New-Item -ItemType Directory -Path (Join-Path $root 'app')).FullName
$csc=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$name='DoubaoTest-'+[guid]::NewGuid().ToString('N')
$code=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Watchdog.cs'))
[IO.File]::WriteAllText("$root\Watchdog.cs",$code.Replace('WebChatBackup-Doubao',$name))
@'
using System.IO;
using System.Threading;
class FakeTimer {
    static void Main() {
        File.AppendAllText("starts", "x");
        if (File.ReadAllText("starts").Length == 1) return;
        while (File.Exists(@"..\enabled")) Thread.Sleep(100);
    }
}
'@ | Set-Content -LiteralPath "$root\FakeTimer.cs" -Encoding ascii
& $csc /nologo /target:winexe "/out:$app\DoubaoTimer.exe" "$root\FakeTimer.cs"
if($LASTEXITCODE){throw 'Fake timer compilation failed'}
& $csc /nologo /target:winexe "/out:$app\DoubaoWatchdog.exe" "$root\Watchdog.cs"
if($LASTEXITCODE){throw 'Watchdog compilation failed'}
function Start-TestWatchdog {
 Start-Process -FilePath "$app\DoubaoWatchdog.exe" -WorkingDirectory $app -WindowStyle Hidden -PassThru
}
$flag=New-Item -ItemType File -Path "$root\enabled"
try {
 $guard=Start-TestWatchdog
 for($i=0;$i -lt 60;$i++){
  Start-Sleep -Milliseconds 250
  if((Test-Path "$app\starts") -and (Get-Content "$app\starts" -Raw) -eq 'xx'){break}
 }
 if((Get-Content "$app\starts" -Raw) -ne 'xx'){throw 'Expected exactly one timer restart'}
 $duplicate=Start-TestWatchdog
 if(!$duplicate.WaitForExit(3000) -or $guard.HasExited){throw 'Watchdog singleton failed'}
} finally {
 Remove-Item -LiteralPath $flag.FullName
}
if(!$guard.WaitForExit(8000)){throw 'Watchdog did not respect pause'}
$paused=Start-TestWatchdog
if(!$paused.WaitForExit(3000) -or (Get-Content "$app\starts" -Raw) -ne 'xx'){
 throw 'Watchdog relaunched timer while paused'
}
Write-Output 'Watchdog restart, singleton, pause and paused login passed.'
