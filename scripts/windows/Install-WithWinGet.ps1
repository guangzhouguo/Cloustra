[CmdletBinding(DefaultParameterSetName = 'Local')]
param(
    [Parameter(ParameterSetName = 'Local')]
    [string]$PackageDirectory = $PSScriptRoot,
    [Parameter(Mandatory, ParameterSetName = 'GitHub')]
    [ValidatePattern('^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')]
    [string]$Repository,
    [Parameter(Mandatory, ParameterSetName = 'GitHub')]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$')]
    [string]$Tag,
    [string]$InstallDirectory,
    [ValidatePattern('^[A-Fa-f0-9]{64}$')]
    [string]$ExpectedInstallerSha256,
    [switch]$EnableLocalManifest,
    [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Read-InstallerMetadata([string]$Directory) {
    $metadata = Get-Content -LiteralPath (Join-Path $Directory 'Cloustra-WinGet.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($metadata.format -ne 1 -or $metadata.packageIdentifier -cnotmatch '^Cloustra\.(?:Development|Desktop)(?:\.Smoke[a-f0-9]{8,24})?$' -or
        $metadata.publisher -cne 'Cloustra' -or
        $metadata.productCode -cne ($metadata.packageIdentifier + '_is1') -or
        $metadata.packageVersion -cnotmatch '^\d+\.\d+\.\d+$' -or
        $metadata.installer -cne ('Cloustra-' + $metadata.packageVersion + '-Windows-x64-Setup.exe') -or
        $metadata.sha256 -cnotmatch '^[a-f0-9]{64}$') {
        throw 'Invalid Cloustra installer metadata.'
    }
    $expectedName = switch -CaseSensitive ($metadata.packageIdentifier) {
        'Cloustra.Development' { 'Cloustra Development' }
        'Cloustra.Desktop' { 'Cloustra' }
        default { $metadata.packageIdentifier }
    }
    if ($metadata.packageName -cne $expectedName) { throw 'Invalid Cloustra installer name.' }
    return $metadata
}

function New-PrivateDirectory([string]$Path) {
    New-Item -ItemType Directory -Path $Path | Out-Null
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl.SetOwner($owner)
    foreach ($sid in @($owner, (New-Object Security.Principal.SecurityIdentifier 'S-1-5-18'), (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544'))) {
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

function Enable-LocalManifestSetting([string]$Directory) {
    # Elevate only the fixed Microsoft WinGet setting. Repository, tag and install
    # arguments are never evaluated in the administrator process.
    $package = Get-AppxPackage -Name Microsoft.DesktopAppInstaller | Select-Object -First 1
    if (-not $package) { throw 'The official Microsoft App Installer package is required to enable local manifests.' }
    $trustedWinGet = Join-Path $package.InstallLocation 'winget.exe'
    $signature = Get-AuthenticodeSignature -LiteralPath $trustedWinGet
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation(?:,|$)') {
        throw 'Microsoft WinGet publisher verification failed. Local manifests were not enabled.'
    }
    $script = @'
$ErrorActionPreference = 'Stop'
& '__WINGET__' settings --enable LocalManifestFiles
exit $LASTEXITCODE
'@
    $script = $script.Replace('__WINGET__', $trustedWinGet.Replace("'", "''"))
    $scriptPath = Join-Path $Directory 'Enable-LocalManifest.ps1'
    [IO.File]::WriteAllText($scriptPath, $script, (New-Object Text.UTF8Encoding($false)))
    $powershell = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
    Write-Host 'Enabling WinGet local manifests. Approve the Windows UAC prompt if shown; no terminal commands need to be entered.'
    $arguments = @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $scriptPath + '"'))
    try {
        $process = Start-Process -FilePath $powershell -Verb RunAs -ArgumentList $arguments -WindowStyle Hidden -PassThru -Wait
    } catch { throw 'Windows administrator approval was not granted. No installation was started.' }
    if ($process.ExitCode -ne 0) { throw ('Enabling WinGet local manifests failed: ' + $process.ExitCode) }
}

# Only one installer is exposed, on a random loopback port and unguessable path.
# TcpListener needs no URL ACL, firewall rule, certificate, or administrator service.
$downloadServer = {
    param([string]$Installer, [string]$Token)
    $listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    Write-Output $port
    try {
        while ($true) {
            while (-not $listener.Pending()) { Start-Sleep -Milliseconds 100 }
            $client = $listener.AcceptTcpClient()
            try {
                $client.ReceiveTimeout = 5000
                $client.SendTimeout = 15000
                $stream = $client.GetStream()
                $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::ASCII, $false, 4096, $true)
                $first = $reader.ReadLine()
                $headerSize = 0
                $headers = @{}
                while ($true) {
                    $line = $reader.ReadLine()
                    if ([string]::IsNullOrEmpty($line)) { break }
                    $headerSize += $line.Length
                    if ($headerSize -gt 16384) { throw 'Request headers too large.' }
                    $separator = $line.IndexOf(':')
                    if ($separator -gt 0) { $headers[$line.Substring(0, $separator).ToLowerInvariant()] = $line.Substring($separator + 1).Trim() }
                }
                $request = $first.Split(' ')
                $valid = $request.Length -eq 3 -and $request[0] -in @('GET', 'HEAD') -and
                    $request[1] -ceq ('/' + $Token + '/installer.exe') -and
                    $headers['host'] -eq ('127.0.0.1:' + $port)
                if (-not $valid) {
                    $bytes = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 404 Not Found" + [Environment]::NewLine + "Content-Length: 0" + [Environment]::NewLine + "Connection: close" + [Environment]::NewLine + [Environment]::NewLine)
                    $stream.Write($bytes, 0, $bytes.Length)
                    continue
                }
                $file = [IO.File]::OpenRead($Installer)
                try {
                    $start = 0L
                    $end = $file.Length - 1
                    $status = '200 OK'
                    $rangeHeader = ''
                    if ($headers.ContainsKey('range')) {
                        if ($headers['range'] -cnotmatch '^bytes=(\d+)-(\d*)$') { throw 'Unsupported range.' }
                        $start = [long]$Matches[1]
                        if ($Matches[2]) { $end = [long]$Matches[2] }
                        if ($start -lt 0 -or $end -lt $start -or $end -ge $file.Length) { throw 'Invalid range.' }
                        $status = '206 Partial Content'
                        $rangeHeader = 'Content-Range: bytes ' + $start + '-' + $end + '/' + $file.Length + [Environment]::NewLine
                    }
                    $remaining = $end - $start + 1
                    $response = 'HTTP/1.1 ' + $status + [Environment]::NewLine + 'Content-Type: application/octet-stream' + [Environment]::NewLine +
                        'Content-Length: ' + $remaining + [Environment]::NewLine + 'Accept-Ranges: bytes' + [Environment]::NewLine +
                        $rangeHeader + 'Connection: close' + [Environment]::NewLine + [Environment]::NewLine
                    $bytes = [Text.Encoding]::ASCII.GetBytes($response)
                    $stream.Write($bytes, 0, $bytes.Length)
                    if ($request[0] -eq 'GET') {
                        [void]$file.Seek($start, [IO.SeekOrigin]::Begin)
                        $buffer = New-Object byte[] 65536
                        while ($remaining -gt 0) {
                            $count = $file.Read($buffer, 0, [int][Math]::Min($buffer.Length, $remaining))
                            if ($count -eq 0) { throw 'Unexpected installer EOF.' }
                            $stream.Write($buffer, 0, $count)
                            $remaining -= $count
                        }
                    }
                } finally { $file.Dispose() }
            } catch {
                # A failed client must not terminate the private download bridge.
            } finally { $client.Dispose() }
        }
    } finally { $listener.Stop() }
}

$scratch = $null
$serverJob = $null
try {
    if ([Environment]::OSVersion.Version.Major -lt 10 -or -not [Environment]::Is64BitOperatingSystem) {
        throw 'Windows 10/11 x64 is required.'
    }
    $winget = (Get-Command winget.exe -ErrorAction Stop).Source
    $scratch = Join-Path ([IO.Path]::GetTempPath()) ('Cloustra-WinGet-' + [Guid]::NewGuid().ToString('N'))
    New-PrivateDirectory $scratch
    if (-not $ValidateOnly) {
        $settingsText = & $winget settings export
        if ($LASTEXITCODE -ne 0) { throw 'Unable to read WinGet settings.' }
        $settings = ($settingsText -join [Environment]::NewLine) | ConvertFrom-Json
        if (-not $settings.adminSettings.LocalManifestFiles) {
            if (-not $EnableLocalManifest) { throw 'Ask the installation Agent to rerun with -EnableLocalManifest; no manual terminal command is required.' }
            Enable-LocalManifestSetting $scratch
            $settingsText = & $winget settings export
            if ($LASTEXITCODE -ne 0) { throw 'Unable to verify the WinGet setting after administrator approval.' }
            $settings = ($settingsText -join [Environment]::NewLine) | ConvertFrom-Json
            if (-not $settings.adminSettings.LocalManifestFiles) { throw 'WinGet local manifests remain disabled.' }
        }
    }
    if ($PSCmdlet.ParameterSetName -eq 'GitHub') {
        $gh = (Get-Command gh.exe -ErrorAction Stop).Source
        $private = & $gh api ('repos/' + $Repository) --jq .private
        if ($LASTEXITCODE -ne 0 -or ($private -join '').Trim() -cne 'true') { throw 'An accessible private installer repository is required.' }
        & $gh release download $Tag --repo $Repository --pattern Cloustra-WinGet.json --dir $scratch
        if ($LASTEXITCODE -ne 0) { throw 'Unable to download private installer metadata.' }
        $metadata = Read-InstallerMetadata $scratch
        $PackageDirectory = $scratch
    } else {
        $PackageDirectory = [IO.Path]::GetFullPath($PackageDirectory)
        $metadata = Read-InstallerMetadata $PackageDirectory
    }
    if ($ExpectedInstallerSha256 -and $metadata.sha256 -cne $ExpectedInstallerSha256.ToLowerInvariant()) {
        throw 'Installer metadata does not match the caller-pinned SHA-256. Installation cancelled.'
    }
    if ($PSCmdlet.ParameterSetName -eq 'GitHub') {
        & $gh release download $Tag --repo $Repository --pattern $metadata.installer --dir $scratch
        if ($LASTEXITCODE -ne 0) { throw 'Unable to download the private installer.' }
    }
    $installer = Join-Path $PackageDirectory $metadata.installer
    $item = Get-Item -LiteralPath $installer
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'A regular installer file is required.' }
    if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant() -cne $metadata.sha256) {
        throw 'Installer SHA-256 mismatch. Installation cancelled.'
    }
    $token = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
    $serverJob = Start-Job -ScriptBlock $downloadServer -ArgumentList $installer, $token
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    $port = $null
    while ([DateTime]::UtcNow -lt $deadline) {
        $messages = @(Receive-Job -Job $serverJob -Keep -ErrorAction Stop)
        if ($messages.Count) { $port = [int]$messages[0]; break }
        if ($serverJob.State -in @('Failed', 'Stopped', 'Completed')) { throw 'Private download bridge failed to start.' }
        Start-Sleep -Milliseconds 100
    }
    if (-not $port) { throw 'Timed out starting the private download bridge.' }
    $manifest = @{
        PackageIdentifier = $metadata.packageIdentifier
        PackageVersion = $metadata.packageVersion
        PackageLocale = 'en-US'
        Publisher = $metadata.publisher
        PackageName = $metadata.packageName
        License = 'Proprietary'
        ShortDescription = 'Cloustra desktop for Windows'
        InstallerType = 'inno'
        Scope = 'user'
        MinimumOSVersion = '10.0.0.0'
        UpgradeBehavior = 'deny'
        InstallModes = @('interactive', 'silent', 'silentWithProgress')
        InstallerSwitches = @{
            Silent = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-'
            SilentWithProgress = '/SILENT /SUPPRESSMSGBOXES /NORESTART /SP-'
            InstallLocation = '/DIR="<INSTALLPATH>"'
            Log = '/LOG="<LOGPATH>"'
        }
        AppsAndFeaturesEntries = @(@{DisplayName=$metadata.packageName; Publisher=$metadata.publisher; ProductCode=$metadata.productCode})
        Installers = @(@{
            Architecture='x64'
            InstallerUrl=('http://127.0.0.1:' + $port + '/' + $token + '/installer.exe')
            InstallerSha256=$metadata.sha256
            ProductCode=$metadata.productCode
        })
        ManifestType = 'singleton'
        ManifestVersion = '1.6.0'
    }
    # JSON is a YAML subset and avoids any interpolated YAML or shell fragments.
    $manifestPath = Join-Path $scratch ($metadata.packageIdentifier + '.yaml')
    [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
    if ($ValidateOnly) {
        & $winget validate --manifest $manifestPath --disable-interactivity
    } else {
        $arguments = @('install', '--manifest', $manifestPath, '--scope', 'user', '--silent', '--accept-package-agreements', '--disable-interactivity')
        if (-not $InstallDirectory) {
            if ($metadata.packageIdentifier -ceq 'Cloustra.Desktop') { $InstallDirectory = $env:CLOUSTRA_STABLE_INSTALL_DIR }
            elseif ($metadata.packageIdentifier -ceq 'Cloustra.Development') { $InstallDirectory = $env:CLOUSTRA_INSTALL_DIR }
        }
        if ($InstallDirectory) { $arguments += @('--location', [IO.Path]::GetFullPath($InstallDirectory)) }
        Write-Host ('Installing ' + $metadata.packageIdentifier + ' ' + $metadata.packageVersion + ' with WinGet...')
        & $winget @arguments
    }
    if ($LASTEXITCODE -ne 0) { throw ('WinGet failed with exit code ' + $LASTEXITCODE + '. No fallback installer was run.') }
} finally {
    if ($serverJob) { Stop-Job -Job $serverJob; Remove-Job -Job $serverJob -Force }
    if ($scratch -and (Test-Path -LiteralPath $scratch)) {
        $temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        $resolvedScratch = [IO.Path]::GetFullPath($scratch)
        if (-not $resolvedScratch.StartsWith($temporaryRoot, [StringComparison]::OrdinalIgnoreCase) -or
            [IO.Path]::GetFileName($resolvedScratch) -notmatch '^Cloustra-WinGet-[a-f0-9]{32}$') { throw 'Unsafe cleanup path.' }
        Remove-Item -LiteralPath $resolvedScratch -Recurse -Force
    }
}
