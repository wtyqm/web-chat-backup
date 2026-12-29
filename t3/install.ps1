param([Parameter(Mandatory)][string]$Package,[Parameter(Mandatory)][string]$Node,
      [Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($Destination)
if($root -match '^C:' -or $root.Contains('"')){throw 'Choose a non-system drive'}

$exe=Join-Path $root 'node.exe'
$worker=Join-Path $root 'worker.cjs'
if(Test-Path $root){throw 'Use a new directory'}
New-Item -ItemType Directory -Path $root | Out-Null
Copy-Item -LiteralPath $Node -Destination $exe
Copy-Item -LiteralPath (Join-Path (Split-Path $Node) 'Node-LICENSE.txt') -Destination $root
Copy-Item -LiteralPath (Join-Path $Package 'worker.cjs') -Destination $worker
if((Get-FileHash $worker).Hash -ne (Get-FileHash (Join-Path $Package 'worker.cjs')).Hash){throw 'Hash mismatch'}
& $exe --no-warnings $worker --check
if($LASTEXITCODE){throw 'Check failed'}
& $exe --no-warnings $worker --init
if($LASTEXITCODE){throw 'Init failed'}
& (Join-Path $PSScriptRoot 'enable.ps1') -Destination $root
