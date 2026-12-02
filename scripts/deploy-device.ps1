<#
  deploy-device.ps1 - One-shot deploy prism-tavern to a self-hosted device.

  Device address comes from the PRISM_DEVICE env var (default kali@127.0.0.1).
  Set it per machine so no private network address is committed to the repo:
    $env:PRISM_DEVICE = 'user@192.168.x.x'

  Purpose: push code + world-templates.json + world-assets to the device, restart the
  service, and health-check. See design-docs/DOC-18 for the full manual and gotchas.

  Usage:
    powershell -ExecutionPolicy Bypass -File scripts\deploy-device.ps1        # asks confirm
    powershell -ExecutionPolicy Bypass -File scripts\deploy-device.ps1 -Force # no confirm

  Gotchas baked in (DO NOT remove):
    - git archive WITHOUT --prefix (avoids nested dir / stale-route bug)
    - world-assets must extract to $HOME (ASSETS_DIR = ../../world-assets from server/app.js)
    - HOST=0.0.0.0 (config default is 127.0.0.1)
    - port 8787, setsid nohup to survive ssh disconnect
    - MD5 verify before extract
#>
param(
  [switch]$Force
)

# Windows console is GBK by default; force UTF-8 for Chinese output.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ErrorActionPreference = 'Stop'
$Device       = if ($env:PRISM_DEVICE) { $env:PRISM_DEVICE } else { 'kali@127.0.0.1' }
$Port         = '8787'
$ProjectRoot  = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path   # prism-tavern
$RepoParent   = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path # prism-tavern-project
$DataFile     = Join-Path $ProjectRoot 'data\world-templates.json'
$AssetsDir    = Join-Path $RepoParent 'world-assets'
$Tmp          = $env:TEMP
$CodeTar      = Join-Path $Tmp 'prism-code.tar'
$AssetsTar    = Join-Path $Tmp 'world-assets.tar.gz'

function Step([string]$msg) { Write-Host "`n== $msg ==" -ForegroundColor Cyan }

function Invoke-Ssh([string]$remoteCmd) {
  ssh -o BatchMode=yes -o ConnectTimeout=8 $Device $remoteCmd
  if ($LASTEXITCODE -ne 0) { throw "ssh failed: $remoteCmd" }
}

# ---- preflight -------------------------------------------------------------
if (-not (Test-Path $DataFile)) { throw "missing $DataFile" }
if (-not (Test-Path $AssetsDir)) { throw "missing $AssetsDir" }

if (-not $Force) {
  Write-Host "Deploy plan:" -ForegroundColor Yellow
  Write-Host "  device   : $Device"
  Write-Host "  code     : git archive HEAD -> $CodeTar"
  Write-Host "  data     : $DataFile"
  Write-Host "  assets   : $AssetsDir (~140MB) -> \$HOME/world-assets"
  Write-Host "  restart  : kill old node, HOST=0.0.0.0 PORT=$Port setsid nohup"
  $c = Read-Host "`nProceed? (y/N)"
  if ($c -ne 'y') { Write-Host 'Aborted.'; exit 1 }
}

# ---- 1. package ------------------------------------------------------------
Step '1/6 package code + assets'
Push-Location $ProjectRoot
git archive --format=tar -o $CodeTar HEAD
if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'git archive failed' }
Pop-Location
Write-Host "  code tar: $([Math]::Round((Get-Item $CodeTar).Length/1KB)) KB"

Write-Host "  packing assets (may take a moment)..."
tar czf $AssetsTar -C $RepoParent world-assets
if ($LASTEXITCODE -ne 0) { throw 'assets tar failed' }
Write-Host "  assets tar: $([Math]::Round((Get-Item $AssetsTar).Length/1MB)) MB"

# ---- 2. transfer -----------------------------------------------------------
Step '2/6 scp to device'
scp -o BatchMode=yes $CodeTar "$Device`:/tmp/"
if ($LASTEXITCODE -ne 0) { throw 'scp code failed' }
scp -o BatchMode=yes $DataFile "$Device`:/tmp/"
if ($LASTEXITCODE -ne 0) { throw 'scp data failed' }
scp -o BatchMode=yes $AssetsTar "$Device`:/tmp/"
if ($LASTEXITCODE -ne 0) { throw 'scp assets failed' }
Write-Host '  transferred.'

# ---- 3. md5 verify ---------------------------------------------------------
Step '3/6 verify MD5 (assets)'
$localMd5 = (Get-FileHash $AssetsTar -Algorithm MD5).Hash.ToLower()
# NOTE: no embedded double quotes in the remote command (PS 5.1 mangles them when
# passing to native ssh.exe). Split the "hash  filename" output in PowerShell instead.
$remoteMd5 = (Invoke-Ssh 'md5sum /tmp/world-assets.tar.gz').Split(' ')[0].Trim()
Write-Host "  local : $localMd5"
Write-Host "  remote: $remoteMd5"
if ($localMd5 -ne $remoteMd5) { throw 'MD5 mismatch - do NOT extract' }
Write-Host '  match.'

# ---- 4. extract ------------------------------------------------------------
Step '4/6 extract on device'
Invoke-Ssh 'cd ~/prism-tavern && tar -xf /tmp/prism-code.tar && cp /tmp/world-templates.json data/world-templates.json && cd ~ && tar xzf /tmp/world-assets.tar.gz'
Write-Host '  extracted code + data + assets.'

# ---- 5. restart ------------------------------------------------------------
Step '5/6 restart service'
# kill any old server/index.js (no quotes: PS 5.1 mangles embedded double quotes when
# passing to native ssh.exe, and the pattern needs no quoting in bash).
Invoke-Ssh 'pkill -f server/index.js 2>/dev/null; sleep 2; echo old-stopped'
# start fresh, detached
Invoke-Ssh ("cd ~/prism-tavern && HOST=0.0.0.0 PORT=" + $Port + " setsid nohup node server/index.js > /tmp/prism.log 2>&1 < /dev/null &")
Start-Sleep -Seconds 4
Write-Host '  restarted.'

# ---- 6. verify -------------------------------------------------------------
Step '6/6 health + art check'
$health = Invoke-Ssh 'curl -s -m 5 http://127.0.0.1:8787/api/health'
Write-Host "  health: $health"
# NOTE: single quotes inside the -w format survive PS 5.1 -> bash (unlike double quotes).
$artCode = (Invoke-Ssh "curl -s -o /dev/null -w '%{http_code} %{content_type}' -m 5 http://127.0.0.1:8787/art/abyss/characters/char-01-riko.png").Trim()
Write-Host "  /art/char-01-riko.png -> $artCode"
$log = Invoke-Ssh 'tail -3 /tmp/prism.log'
Write-Host "  log tail:`n$log"

Write-Host "`nDone. Device UI: http://$($Device.Split('@')[1]):$Port" -ForegroundColor Green
