param([switch]$ServiceOnly)
$ErrorActionPreference = 'Stop'
$serviceRoot = Join-Path $env:LOCALAPPDATA 'Programs\Cloustra Codex Service\0.165.0-alpha.1.2'
$packageRoot = Join-Path $serviceRoot 'node_modules\@openai\codex'
$executable = Join-Path $serviceRoot 'node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe'
$application = Join-Path $env:LOCALAPPDATA 'Programs\Cloustra Development\Cloustra.exe'
$client = $null
try {
    if (-not $ServiceOnly) {
        # Ask the existing Explorer desktop to create the background owner.
        # A direct child inherits a caller's kill-on-close Windows Job.
        $root = Split-Path $serviceRoot
        $keeper = Join-Path $root 'Keep-Background.ps1'
        if (-not (Test-Path -LiteralPath $keeper) -or -not (Test-Path -LiteralPath $application)) { throw 'The background launcher is not installed.' }
        $request = Join-Path $root 'open-request.json'
        $temporary = $request + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
        $nonce = [Guid]::NewGuid().ToString('D')
        [IO.File]::WriteAllText($temporary, $nonce)
        Move-Item -LiteralPath $temporary -Destination $request -Force
        $shell = New-Object -ComObject Shell.Application
        $desktopHandle = 0
        $desktop = $shell.Windows().FindWindowSW(0,0,8,[ref]$desktopHandle,1)
        if (-not $desktop) { throw 'The Windows desktop is not ready.' }
        $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $keeper + '"'
        $desktop.Document.Application.ShellExecute($powershell,$arguments,$root,'open',0)
        for ($attempt=0; $attempt -lt 90; $attempt++) {
            try { if ([IO.File]::ReadAllText((Join-Path $root 'open-ack.json')).Trim() -eq $nonce) { return } } catch {}
            Start-Sleep -Milliseconds 500
        }
        throw 'The independent background did not confirm startup.'
    }
    if (-not (Test-Path -LiteralPath $executable) -or -not (Test-Path -LiteralPath (Join-Path $packageRoot 'package.json'))) {
        throw 'The standalone Codex service package is missing.'
    }
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $executable
    $start.Arguments = 'app-server daemon start'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.EnvironmentVariables['CODEX_MANAGED_PACKAGE_ROOT'] = $packageRoot
    $start.EnvironmentVariables['CODEX_MANAGED_BY_NPM'] = '1'
    $start.EnvironmentVariables.Remove('NODE_OPTIONS')
    $client = New-Object System.Diagnostics.Process
    $client.StartInfo = $start
    [void]$client.Start()
    $output = $client.StandardOutput.ReadToEndAsync()
    $errors = $client.StandardError.ReadToEndAsync()
    if (-not $client.WaitForExit(30000)) {
        # Own only this startup client. Never stop the daemon or desktop app.
        $client.Kill()
        throw 'Codex shared service startup timed out.'
    }
    [void]$output.GetAwaiter().GetResult()
    [void]$errors.GetAwaiter().GetResult()
    if ($client.ExitCode -ne 0) { throw 'Codex shared service startup failed.' }
    Write-Output 'Codex shared service is running.'
} catch {
    if ($ServiceOnly) { throw }
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show(
        'Cloustra could not start its independent background. Existing Codex sessions were kept running. Please try the desktop shortcut again.',
        'Cloustra', 'OK', 'Error')
    exit 1
} finally {
    if ($client) { $client.Dispose() }
}
