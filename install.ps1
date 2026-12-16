$ErrorActionPreference = 'Stop'

$repository = 'vaguue/over-the-wire'
$asset = 'otw-windows-x64.exe'

if ($env:OVER_THE_WIRE_RELEASES) {
  $releases = $env:OVER_THE_WIRE_RELEASES
}
else {
  $releases = "https://github.com/$repository/releases/latest/download"
}

if ($env:OVER_THE_WIRE_INSTALL_DIR) {
  $installDir = $env:OVER_THE_WIRE_INSTALL_DIR
}
else {
  $installDir = Join-Path $env:LOCALAPPDATA 'Programs\over-the-wire'
}

if (-not [Environment]::Is64BitOperatingSystem) {
  throw 'There is no standalone otw for 32-bit Windows. With Node.js installed: npm install --global over-the-wire'
}

$downloaded = Join-Path $installDir 'otw.download.exe'
$installed = Join-Path $installDir 'otw.exe'

Write-Host '[*] Installing over-the-wire for windows x64'

New-Item -ItemType Directory -Force -Path $installDir | Out-Null

try {
  Invoke-WebRequest -Uri "$releases/$asset" -OutFile $downloaded -UseBasicParsing
}
catch {
  throw "Could not download $releases/$asset"
}

$version = $null

try {
  $version = & $downloaded --version

  if ($LASTEXITCODE -ne 0) {
    $version = $null
  }
}
catch {
  $version = $null
}

if (-not $version) {
  Remove-Item -Force $downloaded
  throw "What was downloaded from $releases/$asset does not run on this system"
}

Move-Item -Force $downloaded $installed

Write-Host "[*] otw $version is installed in $installDir"

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')

if (-not $userPath) {
  $userPath = ''
}

if (($userPath -split ';') -notcontains $installDir) {
  [Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';'), $installDir) -join ';').TrimStart(';'), 'User')
  Write-Host "[*] $installDir is added to the PATH of this user. Open a new terminal to use otw"
}

Write-Host '[*] Capturing and sending packets needs Npcap (https://npcap.com) and an elevated terminal'
