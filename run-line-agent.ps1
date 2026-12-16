param(
  [Parameter(Mandatory)][string] $McpDir,
  [string] $Node,
  [Parameter(Mandatory)][string] $Python,
  [Parameter(Mandatory)][string] $SqliteDll,
  [string] $CuaDriver,
  [Parameter(Mandatory)][string] $DataDir,
  [int] $Port,
  [switch] $EnableSender,
  [switch] $NewMessagesOnly,
  [switch] $IgnoreSavedMcpConfig
)

& (Join-Path $PSScriptRoot 'scripts/run-line-agent.ps1') @PSBoundParameters
