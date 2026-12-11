param(
  [Parameter(Mandatory)] [string] $Source,
  [Parameter(Mandatory)] [string] $Destination,
  [switch] $WithWindowsSender
)

$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path -LiteralPath $Source).Path
$Destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
if (Test-Path -LiteralPath $Destination) { throw 'Choose a new destination directory' }
$package = Get-Content -Raw -LiteralPath (Join-Path $Source 'package.json') | ConvertFrom-Json
if ($package.name -ne 'line-desktop-mcp' -or $package.version -ne '3.3.9') {
  throw 'Expected the installed LINE Desktop MCP 3.3.9'
}
$readerPath = 'src/extensions/python/line_scoped_core.py'
$reader = Get-Content -Raw -LiteralPath (Join-Path $Source $readerPath)
$anchor = '        messages.append(message)'
if ([regex]::Matches($reader, [regex]::Escape($anchor)).Count -ne 1) {
  throw 'Reader source differs from the expected LINE Desktop MCP 3.3.9'
}
$addition = @'
        if kind == 7:
            sticker = object_metadata(metadata)
            if isinstance(sticker, dict):
                ids = {}
                for key, field in (('STKPKGID', 'packageId'), ('STKID', 'stickerId')):
                    candidate = sticker.get(key)
                    if type(candidate) is int:
                        candidate = str(candidate)
                    if isinstance(candidate, str) and re.fullmatch(r'[1-9][0-9]{0,19}', candidate):
                        ids[field] = candidate
                if ids:
                    message['media'].setdefault('sticker', {}).update(ids)
'@

if ($WithWindowsSender) {
  $git = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
  $senderPatch = Join-Path (Split-Path -Parent $PSScriptRoot) 'patches/line-desktop-mcp-3.3.9-windows-sender.patch'
  & $git -C $Source apply --check $senderPatch
  if ($LASTEXITCODE -ne 0) { throw 'The sender patch does not match this LINE Desktop MCP source' }
}

$null = New-Item -ItemType Directory -Path $Destination
foreach ($entry in 'src', 'node_modules', 'package.json', 'LICENSE.md') {
  Copy-Item -LiteralPath (Join-Path $Source $entry) -Destination $Destination -Recurse
}
$reader = $reader.Replace($anchor, $addition.TrimEnd() + [Environment]::NewLine + $anchor)
[IO.File]::WriteAllText((Join-Path $Destination $readerPath), $reader, [Text.UTF8Encoding]::new($false))
if ($WithWindowsSender) {
  & $git -C $Destination apply $senderPatch
  if ($LASTEXITCODE -ne 0) { throw 'Could not apply the sender patch to the new MCP copy' }
}
