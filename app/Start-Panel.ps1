[CmdletBinding()]
param([string]$NodeExecutable, [ValidateRange(0,65535)][int]$Port, [string]$ThreadId)
# ASCII only for Windows PowerShell 5.1. Pass literal argv, including paths with spaces.
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
if (-not $NodeExecutable) {
  foreach ($candidate in @(Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue)) {
    $nodeVersion = [string](& $candidate.Source --version)
    if ($LASTEXITCODE -eq 0 -and $nodeVersion -match '^v(\d+)\.' -and [int]$Matches[1] -ge 22) { $NodeExecutable = $candidate.Source; break }
  }
}
if (-not $NodeExecutable -or -not (Test-Path -LiteralPath $NodeExecutable -PathType Leaf)) {
  throw 'Install Node.js 22 or newer on PATH, or pass -NodeExecutable.'
}
# Do not leak an inherited PowerShell stdout pipe into the long-lived server.
# Start-Process without redirected handles detaches the launcher on Windows.
# A private one-use receipt returns the URL, including for non-primary tasks.
$nonce = [guid]::NewGuid().ToString('N')
$receipt = Join-Path $PSScriptRoot ".runtime\launch-$nonce.json"
$arguments = @(('"' + (Join-Path $PSScriptRoot 'cli.mjs') + '"'), 'start', '--receipt', $nonce)
if ($PSBoundParameters.ContainsKey('Port')) { $arguments += @('--port', [string]$Port) }
if ($ThreadId -and $ThreadId -notmatch '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$') { throw 'Invalid thread UUID.' }
if ($ThreadId) { $arguments += @('--thread', $ThreadId) }
try {
  $launcher = Start-Process -FilePath $NodeExecutable -ArgumentList $arguments -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
  if (-not $launcher.WaitForExit(40000)) { throw 'ThreadBrief startup timed out. Run node app/cli.mjs doctor.' }
  if (-not (Test-Path -LiteralPath $receipt -PathType Leaf)) { throw 'ThreadBrief could not start. Check Node.js 22+ and run node app/cli.mjs start --no-open for details.' }
  $result = Get-Content -LiteralPath $receipt -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($result.error) { throw $result.error }
  if ($result.url -notmatch '^http://127\.0\.0\.1:\d{1,5}/panel/[A-Za-z0-9_-]{32}$') { throw 'Invalid ThreadBrief launch receipt.' }
  Write-Output $result.url
} finally {
  if (Test-Path -LiteralPath $receipt -PathType Leaf) { Remove-Item -LiteralPath $receipt -Force }
  if ($launcher) { $launcher.Dispose() }
}
