param(
  [Parameter(Mandatory)][string] $McpDir,
  [string] $Node = 'node',
  [Parameter(Mandatory)][string] $Python,
  [Parameter(Mandatory)][string] $SqliteDll,
  [string] $CuaDriver,
  [Parameter(Mandatory)][string] $DataDir,
  [int] $Port = 3034,
  [switch] $EnableSender,
  [switch] $NewMessagesOnly,
  [switch] $IgnoreSavedMcpConfig
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$nodeProgram = (Get-Command -Name $Node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
if ($Port -lt 1 -or $Port -gt 65535) { throw 'Invalid port.' }
if (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) { throw "Port $Port is already in use." }
$data = (New-Item -ItemType Directory -Force -Path $DataDir).FullName
$mcpConfig = Join-Path $data 'mcp-config.json'
if (!$IgnoreSavedMcpConfig -and (Test-Path -LiteralPath $mcpConfig -PathType Leaf)) {
  $senderEnabled = $(if ($EnableSender) { '1' } else { '0' })
  $savedConfig = & $nodeProgram (Join-Path $PSScriptRoot 'read-mcp-config.mjs') $mcpConfig $senderEnabled
  if ($LASTEXITCODE -ne 0) { throw 'Saved MCP configuration is invalid. To start with the launcher settings, use -IgnoreSavedMcpConfig.' }
  foreach ($setting in ($savedConfig | ConvertFrom-Json).PSObject.Properties) {
    [Environment]::SetEnvironmentVariable($setting.Name, $setting.Value, 'Process')
  }
} else {
  $env:LINE_MCP_DIR = (Resolve-Path -LiteralPath $McpDir).Path
  $env:LINE_MCP_NODE = $nodeProgram
  $env:LINE_MCP_PYTHON = (Resolve-Path -LiteralPath $Python).Path
  $env:LINE_MCP_SQLITE3MC_DLL = (Resolve-Path -LiteralPath $SqliteDll).Path
  if ($CuaDriver) { $env:LINE_MCP_CUA_DRIVER = (Resolve-Path -LiteralPath $CuaDriver).Path }
}
if ($EnableSender -and (-not $env:LINE_MCP_CUA_DRIVER -or -not (Test-Path -LiteralPath $env:LINE_MCP_CUA_DRIVER -PathType Leaf))) {
  throw 'EnableSender requires an existing CUA driver.'
}
if ($EnableSender) {
  $scope = $env:LINE_AGENT_SEND_ROOM | ConvertFrom-Json
  if ($scope.account -cnotmatch '^sender:[a-f0-9]{24}$' -or $scope.chat -cnotmatch '^chat:[a-f0-9]{24}$') {
    throw 'EnableSender requires LINE_AGENT_SEND_ROOM with one verified account and chat.'
  }
}
$logs = (New-Item -ItemType Directory -Force -Path (Join-Path $data 'agent-runtime')).FullName
$env:MODE = 'mock'
$env:PORT = [string] $Port
$env:LINE_AGENT_ALLOW_SEND = $(if ($EnableSender) { '1' } else { '0' })
$env:LINE_DESKTOP_BRIDGE_SECRET = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:LINE_DESKTOP_ROOMS_FILE = Join-Path $data 'line-desktop-rooms.json'
$env:LINE_DESKTOP_SENDERS_FILE = Join-Path $data 'line-desktop-sender-aliases.json'
$env:LINE_DESKTOP_INBOX_FILE = Join-Path $data 'line-log.sqlite'
if ($NewMessagesOnly) {
  $cutoffPath = Join-Path $data 'line-live-since.txt'
  if (-not (Test-Path -LiteralPath $cutoffPath)) {
    [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() | Set-Content -LiteralPath $cutoffPath
  }
  $env:LINE_DESKTOP_RECEIVE_AFTER = (Get-Content -Raw -LiteralPath $cutoffPath).Trim()
}

& $nodeProgram (Join-Path $PSScriptRoot 'check-env.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Runtime environment validation failed' }
if ($env:WORKSPACE_PORT -and (Get-NetTCPConnection -State Listen -LocalPort ([int]$env:WORKSPACE_PORT) -ErrorAction SilentlyContinue)) {
  throw 'WORKSPACE_PORT is already in use.'
}

$specs = [ordered]@{
  server = @('server.mjs')
  watch = @('desktop-bridge.mjs', '--manage')
}
if (-not $NewMessagesOnly) { $specs['history'] = @('desktop-bridge.mjs', '--backfill') }
if ($EnableSender) { $specs['sender'] = @('desktop-bridge.mjs', '--agent-send') }
$children = @{}

function Start-LineChild([string] $Name) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
  $arguments = @{
    FilePath=$nodeProgram; WorkingDirectory=$project; ArgumentList=$specs[$Name]
    WindowStyle='Hidden'; PassThru=$true
    RedirectStandardOutput=(Join-Path $logs "$Name-$stamp.out")
    RedirectStandardError=(Join-Path $logs "$Name-$stamp.err")
  }
  $children[$Name] = Start-Process @arguments
}

try {
  Start-LineChild 'server'
  $ready = $false
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    if ($children['server'].HasExited) { throw "LINE Webhook failed to start. See $logs." }
    try {
      $ready = [bool] (Invoke-RestMethod "http://127.0.0.1:$Port/health" -TimeoutSec 1).ok
      if ($ready) { break }
    } catch { }
    Start-Sleep -Milliseconds 250
  }
  if (-not $ready) { throw 'LINE Webhook did not become ready.' }
  foreach ($name in $specs.Keys) { if ($name -ne 'server') { Start-LineChild $name } }
  Write-Output "LINE Webhook ready on port $Port"
  while ($true) {
    Start-Sleep -Seconds 5
    foreach ($name in $specs.Keys) {
      if ($children[$name].HasExited) { Start-LineChild $name }
    }
  }
} finally {
  foreach ($child in $children.Values) {
    if (-not $child.HasExited) { Stop-Process -InputObject $child -ErrorAction SilentlyContinue }
  }
}
