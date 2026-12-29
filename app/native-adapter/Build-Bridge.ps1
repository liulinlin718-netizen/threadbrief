[CmdletBinding()]
param([string]$NodeExecutable, [string]$CodexExecutable, [string]$DesktopExecutable, [switch]$ValidateOnly)
# ASCII source; generated JSON is UTF-8 without a BOM for Node and PS 5.1.
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
$adapterRoot = $PSScriptRoot
$appRoot = Split-Path -Parent $adapterRoot
$verified = @(Get-Content -LiteralPath (Join-Path $adapterRoot 'verified-cli.json') -Raw -Encoding UTF8 | ConvertFrom-Json | ForEach-Object { $_ })
$approvedHashes = @($verified | ForEach-Object { $_.sha256 })
if (-not $approvedHashes.Count -or @($approvedHashes | Where-Object { $_ -notmatch '^[a-f0-9]{64}$' }).Count) { throw 'Invalid CLI compatibility manifest.' }
if (-not $NodeExecutable) {
  foreach ($candidate in @(Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue)) {
    $nodeVersion = [string](& $candidate.Source --version)
    if ($LASTEXITCODE -eq 0 -and $nodeVersion -match '^v(\d+)\.' -and [int]$Matches[1] -ge 22) { $NodeExecutable = $candidate.Source; break }
  }
}
if (-not $NodeExecutable -or -not (Test-Path -LiteralPath $NodeExecutable -PathType Leaf)) { throw 'Install Node.js 22 or newer on PATH, or pass -NodeExecutable.' }
$NodeExecutable = (Resolve-Path -LiteralPath $NodeExecutable).Path
$nodeVersion = [string](& $NodeExecutable --version)
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 22) { throw 'Node.js 22 or newer is required.' }

if (-not $CodexExecutable) {
  $cliRoot = Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\bin'
  $candidates = @(Get-ChildItem -LiteralPath $cliRoot -Directory -ErrorAction SilentlyContinue |
    ForEach-Object { Join-Path $_.FullName 'codex.exe' })
  $candidates += @(Get-Command codex.exe -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
  $found = @{}
  foreach ($candidate in @($candidates | Select-Object -Unique)) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
      $hash = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash
      if (-not $found.ContainsKey($hash)) { $found[$hash] = $candidate }
      if ($hash -eq $approvedHashes[0]) { break }
    }
  }
  foreach ($expected in $approvedHashes) {
    if ($found.ContainsKey($expected)) { $CodexExecutable = $found[$expected]; break }
  }
}
if (-not $CodexExecutable -or -not (Test-Path -LiteralPath $CodexExecutable -PathType Leaf)) { throw 'A verified Codex CLI was not found. Check verified-cli.json or use Start-Panel.cmd for the local preset library.' }
$CodexExecutable = (Resolve-Path -LiteralPath $CodexExecutable).Path
$actualHash = (Get-FileHash -LiteralPath $CodexExecutable -Algorithm SHA256).Hash
if ($actualHash -notin $approvedHashes) { throw 'Codex binary is unverified. Revalidate this adapter before using a different CLI build.' }

Import-Module (Join-Path $PSHOME 'Modules\Appx\Appx.psd1') -ErrorAction Stop
$packages = @(Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending)
$desktopPackage = $null
if ($DesktopExecutable) {
  if (-not (Test-Path -LiteralPath $DesktopExecutable -PathType Leaf)) { throw 'The specified desktop executable does not exist.' }
  $DesktopExecutable = (Resolve-Path -LiteralPath $DesktopExecutable).Path
  foreach ($package in $packages) {
    $packageExecutable = Join-Path $package.InstallLocation 'app\ChatGPT.exe'
    if ([string]::Equals($DesktopExecutable, $packageExecutable, [StringComparison]::OrdinalIgnoreCase)) { $desktopPackage = $package; break }
  }
} else {
  foreach ($package in $packages) {
    $packageExecutable = Join-Path $package.InstallLocation 'app\ChatGPT.exe'
    if (Test-Path -LiteralPath $packageExecutable -PathType Leaf) { $DesktopExecutable = $packageExecutable; $desktopPackage = $package; break }
  }
}
if (-not $DesktopExecutable) { throw 'Install the Codex desktop app, or pass -DesktopExecutable.' }
$desktopAppId = $null
if ($desktopPackage) {
  $manifest = Get-AppxPackageManifest -Package $desktopPackage.PackageFullName
  $application = @($manifest.Package.Applications.Application | Where-Object { ($_.Executable -replace '/', '\') -eq 'app\ChatGPT.exe' }) | Select-Object -First 1
  if (-not $application) { throw 'The Codex package application entry changed. Revalidate the desktop launcher.' }
  $desktopAppId = [string]$application.Id
}
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { $compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'The .NET Framework C# compiler is required.' }
$settings = [ordered]@{
  nodeExecutable = $NodeExecutable
  realCodexExecutable = $CodexExecutable
  realCodexSha256 = $actualHash.ToLowerInvariant()
  realCodexVersion = ($verified | Where-Object { $_.sha256 -eq $actualHash } | Select-Object -First 1).version
  desktopExecutable = $DesktopExecutable
  desktopPackageFamilyName = if ($desktopPackage) { $desktopPackage.PackageFamilyName } else { $null }
  desktopAppId = $desktopAppId
  dataDirectory = Join-Path $appRoot 'data'
  currentThreadBinding = Join-Path $appRoot 'current-thread.json'
  evidenceDirectory = Join-Path $adapterRoot '.runtime'
  automaticPanelMount = $true
  mcpExecutionGateway = $true
  toolPolicyHooks = $true
  panelMetadataFile = Join-Path $appRoot '.runtime\server.json'
  nativeEvidenceDirectory = Join-Path $appRoot '.runtime\native-evidence'
}
if ($ValidateOnly) { $settings | ConvertTo-Json -Depth 4; return }
$outputExecutable = Join-Path $adapterRoot 'threadbrief-codex.exe'
$temporary = Join-Path $adapterRoot ("bridge-" + [guid]::NewGuid().ToString('N') + '.tmp.exe')
$configFile = Join-Path $adapterRoot 'runtime-config.json'
$configTemp = $temporary + '.json'
$rollbackDirectory = Join-Path $adapterRoot '.runtime\rollback'
New-Item -ItemType Directory -Force -Path $rollbackDirectory | Out-Null
$previousBridge = Join-Path $rollbackDirectory 'threadbrief-codex.exe'
$previousConfig = Join-Path $rollbackDirectory 'runtime-config.json'
function Publish-ThreadBriefFile([string]$SourceFile, [string]$OutputFile, [string]$BackupFile) {
  # A scanner can briefly deny delete sharing on a newly compiled binary.
  # Keep the same atomic operation on retries. Never remove an installed file.
  $replace = [IO.File]::Exists($OutputFile)
  $wait = 40
  $watch = [Diagnostics.Stopwatch]::StartNew()
  while ($true) {
    try {
      if ($replace) { [IO.File]::Replace($SourceFile, $OutputFile, $BackupFile) }
      else { [IO.File]::Move($SourceFile, $OutputFile) }
      return
    } catch {
      $cause = $_.Exception.GetBaseException()
      $code = $cause.HResult -band 0xFFFF
      if ($cause -isnot [IO.IOException] -or $code -notin @(32,33) -or $watch.ElapsedMilliseconds -ge 4000 -or
        -not [IO.File]::Exists($SourceFile) -or [IO.File]::Exists($OutputFile) -ne $replace) { throw }
      Start-Sleep -Milliseconds $wait
      $wait = [Math]::Min(320, $wait * 2)
    }
  }
}
function Publish-ThreadBriefPair([string]$Bridge, [string]$Config, [string]$BridgeFile, [string]$ConfigFile, [string]$OldBridge, [string]$OldConfig) {
  $hadBridge = [IO.File]::Exists($BridgeFile)
  Publish-ThreadBriefFile $Bridge $BridgeFile $OldBridge
  try { Publish-ThreadBriefFile $Config $ConfigFile $OldConfig }
  catch {
    if ($hadBridge) { Publish-ThreadBriefFile $OldBridge $BridgeFile $Bridge }
    else { [IO.File]::Move($BridgeFile, $Bridge) }
    throw
  }
}
try {
  & $compiler /nologo /target:exe /optimize+ /reference:System.Web.Extensions.dll "/out:$temporary" (Join-Path $adapterRoot 'CliBridge.cs')
  if ($LASTEXITCODE -ne 0) { throw 'Native adapter compilation failed.' }
  $settings.bridgeSha256 = (Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash.ToLowerInvariant()
  [IO.File]::WriteAllText($configTemp, ($settings | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding($false)))
  Publish-ThreadBriefPair $temporary $configTemp $outputExecutable $configFile $previousBridge $previousConfig
} finally {
  foreach ($file in @($temporary, $configTemp)) {
    if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
  }
}
Write-Output $outputExecutable
