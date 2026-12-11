param(
  [Parameter(Mandatory)][string] $Source,
  [Parameter(Mandatory)][string] $Destination,
  [switch] $WithWindowsSender
)

& (Join-Path $PSScriptRoot 'scripts/prepare-sticker-mcp.ps1') @PSBoundParameters
