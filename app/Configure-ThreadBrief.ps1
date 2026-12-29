[CmdletBinding()]
param(
  [string]$ThreadId, [string]$HostId, [string]$AccountScope, [string]$Title,
  [string]$NodeExecutable, [string]$CodexExecutable, [string]$DesktopExecutable,
  [switch]$ValidateOnly, [switch]$Repair
)
# A local library can bootstrap the bridge. Actual task IDs come from the
# successful app-server lifecycle responses, never a "last conversation".
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
$bindingFile = Join-Path $PSScriptRoot 'current-thread.json'
$bindingExists = Test-Path -LiteralPath $bindingFile -PathType Leaf
if ($Repair -and -not $bindingExists) { throw 'Repair requires an existing current-thread.json.' }
if ($ThreadId) {
  $taskGuid = [guid]::Empty
  if (-not [guid]::TryParseExact($ThreadId, 'D', [ref]$taskGuid) -or $taskGuid -eq [guid]::Empty) { throw 'Use a real task UUID or omit -ThreadId for the local library.' }
  $ThreadId = $taskGuid.ToString()
}
if ($bindingExists) {
  $binding = Get-Content -LiteralPath $bindingFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if (($ThreadId -and $ThreadId -cne $binding.threadId) -or ($HostId -and $HostId -cne $binding.hostId) -or
    ($AccountScope -and $AccountScope -cne $binding.accountScope) -or ($Title -and $Title -cne $binding.title)) {
    throw 'This installation has an existing binding. Use Start-Panel.ps1 -ThreadId UUID for another task. Use a separate installation for another account.'
  }
  if (-not $binding.hostId -or -not $binding.accountScope -or -not $binding.threadId) { throw 'Restore current-thread.json from your backup.' }
}
$buildArguments = @{ NodeExecutable=$NodeExecutable; CodexExecutable=$CodexExecutable; DesktopExecutable=$DesktopExecutable; ValidateOnly=$ValidateOnly }
& (Join-Path $PSScriptRoot 'native-adapter\Build-Bridge.ps1') @buildArguments
if ($ValidateOnly) { return }
if (-not $bindingExists) {
  $config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'native-adapter\runtime-config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $initArgs = @((Join-Path $PSScriptRoot 'cli.mjs'), 'init')
  if ($ThreadId) { $initArgs += @('--thread', $ThreadId) }
  if ($Title) { $initArgs += @('--title', $Title) }
  if ($HostId) { $initArgs += @('--host', $HostId) }
  if ($AccountScope) { $initArgs += @('--account', $AccountScope) }
  & $config.nodeExecutable @initArgs
  if ($LASTEXITCODE -ne 0) { throw 'The panel binding could not be initialized.' }
}
Write-Output 'Configured. Run Start-ThreadBrief-Codex.ps1 -ValidateOnly to check the launcher.'
