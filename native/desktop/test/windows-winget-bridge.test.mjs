import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
const windows = {skip: process.platform !== 'win32', timeout: 30000};
const root = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const helper = join(root, 'scripts/windows/Install-WithWinGet.ps1');
const quote = value => "'" + value.replaceAll("'", "''") + "'";

test('private WinGet bridge supports download, HEAD and ranges and closes after use', windows, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloustra-bridge-test-'));
  const installer = join(directory, 'fixture.exe');
  const content = Buffer.from('0123456789fixture-installer');
  await writeFile(installer, content);
  const command = [
    "$ErrorActionPreference='Stop'",
    '$tokens=$null; $errors=$null',
    '$ast=[System.Management.Automation.Language.Parser]::ParseFile(' + quote(helper) + ',[ref]$tokens,[ref]$errors)',
    "$assignment=$ast.Find({param($node) $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and $node.Left -is [System.Management.Automation.Language.VariableExpressionAst] -and $node.Left.VariablePath.UserPath -eq 'downloadServer'},$true)",
    '$expression=$assignment.Right.Find({param($node) $node -is [System.Management.Automation.Language.ScriptBlockExpressionAst]},$true)',
    '$job=Start-Job -ScriptBlock $expression.ScriptBlock.GetScriptBlock() -ArgumentList ' + quote(installer) + ", 'fixture-only-token'",
    'try {',
    '$deadline=[DateTime]::UtcNow.AddSeconds(15)',
    'while([DateTime]::UtcNow -lt $deadline){ $messages=@(Receive-Job -Job $job -Keep -ErrorAction Stop); if($messages.Count){[Console]::WriteLine($messages[0]); break}; Start-Sleep -Milliseconds 100 }',
    '[void][Console]::ReadLine()',
    '} finally { Stop-Job $job; Remove-Job $job -Force }',
  ].join('\n');
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
  let stderr = '';
  child.stderr.on('data', bytes => { stderr += bytes; });
  const exit = once(child, 'exit');
  try {
    const port = await new Promise((done, fail) => {
      let stdout = '';
      const timer = setTimeout(() => fail(Error('Bridge startup timeout: ' + stderr)), 18000);
      child.stdout.on('data', bytes => {
        stdout += bytes;
        const match = stdout.match(/(?:^|\r?\n)(\d+)\r?\n/);
        if (match) { clearTimeout(timer); done(Number(match[1])); }
      });
      child.once('exit', code => { clearTimeout(timer); fail(Error('Bridge exited ' + code + ': ' + stderr)); });
      child.once('error', error => { clearTimeout(timer); fail(error); });
    });
    const url = 'http://127.0.0.1:' + port + '/fixture-only-token/installer.exe';
    const full = await fetch(url);
    assert.equal(full.status, 200);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), content);
    const head = await fetch(url, {method: 'HEAD'});
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), content.length);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const range = await fetch(url, {headers: {Range: 'bytes=3-8'}});
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range'), 'bytes 3-8/' + content.length);
    assert.equal(await range.text(), '345678');
    assert.equal((await fetch(url.replace('fixture-only-token', 'wrong-token'))).status, 404);
    assert.equal((await fetch('http://127.0.0.1:' + port + '/Cloustra-WinGet.json')).status, 404);
    assert.equal((await fetch(url, {method: 'POST'})).status, 404);
    child.stdin.end('\n');
    const [code] = await Promise.race([exit, new Promise((_, fail) => setTimeout(() => fail(Error('Bridge did not stop.')), 5000))]);
    assert.equal(code, 0, stderr);
    await assert.rejects(fetch(url));
  } finally {
    if (child.exitCode === null) { child.stdin.end('\n'); child.kill(); await exit; }
    await rm(directory, {recursive: true, force: true, maxRetries: 5});
  }
});

test('WinGet install rejects a changed installer before starting a download bridge', windows, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloustra-winget-hash-test-'));
  try {
    const metadata = {format: 1, packageIdentifier: 'Cloustra.Development', packageName: 'Cloustra Development', publisher: 'Cloustra', productCode: 'Cloustra.Development_is1', packageVersion: '0.3.31', installer: 'Cloustra-0.3.31-Windows-x64-Setup.exe', sha256: 'a'.repeat(64)};
    await writeFile(join(directory, 'Cloustra-WinGet.json'), JSON.stringify(metadata));
    await writeFile(join(directory, metadata.installer), 'corrupt synthetic installer');
    await assert.rejects(run('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-PackageDirectory', directory, '-ValidateOnly'], {windowsHide: true}), error => /Installer SHA-256 mismatch/.test(error.stderr));
  } finally { await rm(directory, {recursive: true, force: true, maxRetries: 5}); }
});

test('automatic local-manifest setup refuses an unsigned WinGet before requesting elevation', windows, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloustra-winget-publisher-test-'));
  try {
    await writeFile(join(directory, 'winget.exe'), 'unsigned synthetic executable');
    const command = [
      "$ErrorActionPreference='Stop'",
      '$tokens=$null; $errors=$null',
      '$ast=[System.Management.Automation.Language.Parser]::ParseFile(' + quote(helper) + ',[ref]$tokens,[ref]$errors)',
      "$definition=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Enable-LocalManifestSetting'},$true)",
      '. ([ScriptBlock]::Create($definition.Extent.Text))',
      'function Get-AppxPackage { [pscustomobject]@{InstallLocation=' + quote(directory) + '} }',
      'Enable-LocalManifestSetting ' + quote(directory),
    ].join('\n');
    await assert.rejects(run('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {windowsHide: true}), error => /Microsoft WinGet publisher verification failed/.test(error.stderr));
  } finally { await rm(directory, {recursive: true, force: true, maxRetries: 5}); }
});

test('WinGet install rejects metadata differing from the caller-pinned installer hash', windows, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloustra-winget-pin-test-'));
  try {
    const metadata = {format: 1, packageIdentifier: 'Cloustra.Development', packageName: 'Cloustra Development', publisher: 'Cloustra', productCode: 'Cloustra.Development_is1', packageVersion: '0.3.31', installer: 'Cloustra-0.3.31-Windows-x64-Setup.exe', sha256: 'a'.repeat(64)};
    await writeFile(join(directory, 'Cloustra-WinGet.json'), JSON.stringify(metadata));
    await assert.rejects(run('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-PackageDirectory', directory, '-ExpectedInstallerSha256', 'b'.repeat(64), '-ValidateOnly'], {windowsHide: true}), error => /caller-pinned SHA-256/.test(error.stderr));
  } finally { await rm(directory, {recursive: true, force: true, maxRetries: 5}); }
});
