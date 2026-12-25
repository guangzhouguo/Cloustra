$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$application = Join-Path $env:LOCALAPPDATA 'Programs\Cloustra Development\Cloustra.exe'
$hostRoot = Join-Path (Split-Path $application) 'resources\host'
$node = Join-Path $hostRoot 'runtime\node.exe'
$dataRoot = Join-Path $env:LOCALAPPDATA 'Cloustra Development'
$statusFile = Join-Path $root 'background-status.json'
$created = $false
$mutexName = 'Local\Cloustra.Development.' + [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$mutex = [System.Threading.Mutex]::new($true,$mutexName,[ref]$created)
if (-not $created) { $mutex.Dispose(); exit 0 }
function Start-Host {
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $node
    $start.Arguments = '"' + (Join-Path $hostRoot 'scripts\service-start.mjs') + '"'
    $start.WorkingDirectory = $hostRoot
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.EnvironmentVariables['BUTLER_NATIVE_CHANNEL'] = 'development'
    foreach ($key in @('NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE')) { $start.EnvironmentVariables.Remove($key) }
    $client = New-Object System.Diagnostics.Process
    try {
        $client.StartInfo = $start
        [void]$client.Start()
        $output = $client.StandardOutput.ReadToEndAsync()
        $errors = $client.StandardError.ReadToEndAsync()
        if (-not $client.WaitForExit(120000)) { $client.Kill(); throw 'Backend startup timed out.' }
        [void]$output.GetAwaiter().GetResult()
        [void]$errors.GetAwaiter().GetResult()
        if ($client.ExitCode -ne 0) { throw 'Backend startup failed.' }
    } finally { $client.Dispose() }
}
try {
    & (Join-Path $root 'Start-WithCodex.ps1') -ServiceOnly
    Start-Host
    $seen = ''
    $lastAlive = [DateTime]::UtcNow
    $lastPid = 0
    while ($true) {
        $alive = $false
        try {
            $record = Get-Content -LiteralPath (Join-Path $dataRoot 'server-process.json') -Raw | ConvertFrom-Json
            if ($record.root -ine $hostRoot) { throw 'Unexpected host root.' }
            $backend = Get-Process -Id ([int]$record.pid) -ErrorAction Stop
            $alive = $backend.Path -ieq $node
            if ($alive) {
                $lastAlive = [DateTime]::UtcNow
                if ($lastPid -ne $backend.Id) {
                    $lastPid = $backend.Id
                    [IO.File]::WriteAllText($statusFile, (@{format=1;managerPid=$PID;backendPid=$lastPid;ready=$true}|ConvertTo-Json -Compress))
                }
            }
        } catch { $alive = $false }
        if (-not $alive -and ([DateTime]::UtcNow - $lastAlive).TotalSeconds -gt 10) {
            # Honor the application's explicit Stop; never restart a user-paused
            # backend or retry model messages. Allow stop/start recovery to finish.
            if (Test-Path -LiteralPath (Join-Path $dataRoot 'background-paused')) { break }
            throw 'The backend exited unexpectedly.'
        }
        if ($alive) {
            try {
                $request = [IO.File]::ReadAllText((Join-Path $root 'open-request.json')).Trim()
                $nonce = [Guid]::Empty
                if ([Guid]::TryParse($request,[ref]$nonce) -and $request -ne $seen) {
                    Start-Process -FilePath $application
                    $seen = $request
                    [IO.File]::WriteAllText((Join-Path $root 'open-ack.json'), $request)
                }
            } catch { # Retry an incomplete request on the next pass.
            }
        }
        Start-Sleep -Seconds 1
    }
} catch {
    [IO.File]::WriteAllText((Join-Path $root 'background-error.txt'), $_.Exception.Message)
    exit 1
} finally {
    [IO.File]::WriteAllText($statusFile, (@{format=1;managerPid=$PID;ready=$false}|ConvertTo-Json -Compress))
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
