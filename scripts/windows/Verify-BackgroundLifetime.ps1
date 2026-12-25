$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'Programs\Cloustra Codex Service'
$fixture=Join-Path $root ('verification-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixture)
$gate=Join-Path $fixture 'gate'
$done=Join-Path $fixture 'done'
$caller=Join-Path $fixture 'caller.ps1'
$launcher=Join-Path $root 'Start-WithCodex.ps1'
[IO.File]::WriteAllText($caller,('while(!(Test-Path -LiteralPath '''+$gate+''')){Start-Sleep -Milliseconds 100}; & '''+$launcher+'''; [IO.File]::WriteAllText('''+$done+''',''done'');Start-Sleep -Seconds 120'))
if (-not ('CloustraLifetimeJob' -as [type])) { Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class CloustraLifetimeJob {
 [StructLayout(LayoutKind.Sequential)] public struct Basic {public long processTime,jobTime; public uint flags;public UIntPtr min,max;public uint active;public UIntPtr affinity;public uint priority,scheduling;}
 [StructLayout(LayoutKind.Sequential)] public struct Io {public ulong a,b,c,d,e,f;}
 [StructLayout(LayoutKind.Sequential)] public struct Extended {public Basic basic;public Io io;public UIntPtr processMemory,jobMemory,peakProcess,peakJob;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern IntPtr CreateJobObject(IntPtr attributes,string name);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool SetInformationJobObject(IntPtr job,int info,ref Extended data,uint length);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
}
'@
}
$job=[CloustraLifetimeJob]::CreateJobObject([IntPtr]::Zero,$null)
$limits=New-Object CloustraLifetimeJob+Extended
$basic=New-Object CloustraLifetimeJob+Basic
$basic.flags=0x2000
$limits.basic=$basic
if(![CloustraLifetimeJob]::SetInformationJobObject($job,9,[ref]$limits,[Runtime.InteropServices.Marshal]::SizeOf($limits))){throw 'Could not set fixture Job limits.'}
$start=New-Object Diagnostics.ProcessStartInfo
$start.FileName=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$start.Arguments='-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+$caller+'"'
$start.UseShellExecute=$false;$start.CreateNoWindow=$true
$process=[Diagnostics.Process]::Start($start)
try{
 if(![CloustraLifetimeJob]::AssignProcessToJobObject($job,$process.Handle)){throw 'Could not assign fixture caller to Job.'}
 [IO.File]::WriteAllText($gate,'go')
 for($i=0;$i -lt 120 -and !(Test-Path -LiteralPath $done);$i++){Start-Sleep -Milliseconds 500}
 if(!(Test-Path -LiteralPath $done)){throw 'Launcher did not complete in the fixture Job.'}
 $before=Get-Content -LiteralPath (Join-Path $root 'background-status.json') -Raw|ConvertFrom-Json
 [void][CloustraLifetimeJob]::CloseHandle($job);$job=[IntPtr]::Zero
 if(!$process.WaitForExit(5000)){throw 'Fixture caller did not exit after its Job was closed.'}
 Start-Sleep -Seconds 3
 $after=Get-Content -LiteralPath (Join-Path $root 'background-status.json') -Raw|ConvertFrom-Json
 $owner=Get-Process -Id $after.managerPid -ErrorAction Stop
 $backend=Get-Process -Id $after.backendPid -ErrorAction Stop
 $health=Invoke-RestMethod 'http://127.0.0.1:4327/api/host/capabilities' -TimeoutSec 10
 $codex=$health.readiness.steps|Where-Object id -eq 'codex'
 $result=[pscustomobject]@{callerKilledByJobClose=$process.HasExited;ownerSurvived=($before.managerPid -eq $after.managerPid);backendSurvived=($before.backendPid -eq $after.backendPid);sharedConnection=($codex.state -eq 'done');managerPid=$after.managerPid;backendPid=$after.backendPid}
 $result|ConvertTo-Json
 if(!$result.ownerSurvived -or !$result.backendSurvived -or !$result.sharedConnection){throw 'Background lifetime regression.'}
}finally{
 if($job -ne [IntPtr]::Zero){[void][CloustraLifetimeJob]::CloseHandle($job)}
 if(!$process.HasExited){$process.Kill();[void]$process.WaitForExit(5000)}
 $process.Dispose()
 $cleanup=[IO.Path]::GetFullPath($fixture)
 $base=[IO.Path]::GetFullPath($root).TrimEnd('\')+'\'
 if(!$cleanup.StartsWith($base,[StringComparison]::OrdinalIgnoreCase)){throw 'Invalid verification cleanup path.'}
 Remove-Item -LiteralPath $cleanup -Recurse -Force
}
