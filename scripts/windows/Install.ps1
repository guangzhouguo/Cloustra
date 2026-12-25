$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Version.Major -lt 10) { throw 'Windows 10 or Windows 11 is required.' }
$packageRoot = [IO.Path]::GetFullPath($PSScriptRoot)
if (-not (Test-Path -LiteralPath (Join-Path $packageRoot 'Cloustra.exe'))) { throw 'Extract the complete ZIP before installation.' }
$metadata = Get-Content -LiteralPath (Join-Path $packageRoot 'windows-build.json') -Raw -Encoding UTF8 | ConvertFrom-Json
switch -CaseSensitive ($metadata.release.channel) {
    'stable' { $name = 'Cloustra'; $installRoot = $env:CLOUSTRA_STABLE_INSTALL_DIR; $profile = $env:CLOUSTRA_STABLE_DESKTOP_DATA_DIR }
    'development' { $name = 'Cloustra Development'; $installRoot = $env:CLOUSTRA_INSTALL_DIR; $profile = $env:CLOUSTRA_DESKTOP_DATA_DIR }
    default { throw 'Unrecognized Windows release channel.' }
}
if (-not $installRoot) { $installRoot = Join-Path $env:LOCALAPPDATA ('Programs\' + $name) }
if ([IO.Path]::GetFullPath($installRoot) -ne $packageRoot) {
    if (Test-Path -LiteralPath $installRoot) { throw 'An installation already exists. Exit Cloustra and keep a backup before replacing it.' }
    New-Item -ItemType Directory -Path $installRoot | Out-Null
    Get-ChildItem -LiteralPath $packageRoot -Force | Copy-Item -Destination $installRoot -Recurse
}
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) ($name + '.lnk')))
$shortcut.TargetPath = Join-Path $installRoot 'Cloustra.exe'
$shortcut.Arguments = if ($profile) { '--user-data-dir="' + $profile + '"' } else { '' }
$shortcut.WorkingDirectory = $installRoot
$shortcut.IconLocation = Join-Path $installRoot 'Cloustra.exe'
$shortcut.Save()
Write-Host 'Cloustra installed. Open the desktop shortcut to start.'
