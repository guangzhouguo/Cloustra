import assert from 'node:assert/strict';
import {randomUUID, generateKeyPairSync, sign} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join, resolve, sep} from 'node:path';
import {inventory, verifyTree} from '../native/desktop/windows-update/files.mjs';
import {hashInstaller, packageWindowsInstaller} from './windows-installer.mjs';

if (process.platform !== 'win32') throw Error('Run this isolated installer smoke check on Windows.');
const verificationRoot = resolve('.local/winget-verification');
await mkdir(verificationRoot, {recursive: true});
const root = await mkdtemp(join(verificationRoot, 'installer-smoke-'));
const stable = process.argv.includes('--stable');
const installerOnly = process.argv.includes('--installer-only');
const version = stable ? '1.0.4' : '0.3.31';
const channel = stable ? 'stable' : 'development';
const identity = (stable ? 'Cloustra.Desktop' : 'Cloustra.Development') + '.Smoke' + randomUUID().replaceAll('-', '').slice(0, 24);
const registryPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + identity + '_is1';
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const powershell = command => execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', command], {encoding: 'utf8', windowsHide: true}).trim();
const app = join(root, 'package');
const install = join(root, 'installed');
const uninstaller = join(install + '-uninstall', 'unins000.exe');
let installed = false;
const repository = process.argv.find(value => value.startsWith('--repository='))?.slice('--repository='.length);
let temporaryRelease;
try {
  const release = {channel, buildId: channel + '-20261112000000000-abcdef00', revision: 'b'.repeat(40), ...(stable ? {version,tag:'v'+version} : {})};
  const put = async (path, value) => { await mkdir(join(app, path, '..'), {recursive: true}); await writeFile(join(app, path), value); };
  await mkdir(app);
  await copyFile(join(process.env.SystemRoot, 'System32/where.exe'), join(app, 'Cloustra.exe'));
  await put('resources/app.asar', 'synthetic installer fixture; not a Cloustra desktop');
  const longFile = 'resources/long-path/' + Array(14).fill('long segment 0123456789').join('/') + '/fixture.txt';
  await put(longFile, 'long-path installer fixture');
  await put('resources/host/runtime/node.exe', 'synthetic node');
  await put('resources/host/dist/server/release-info.json', JSON.stringify(release));
  const keys = generateKeyPairSync('ed25519');
  if (stable) {
    process.env.CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR = root;
    await writeFile(join(root,'public.pem'),keys.publicKey.export({type:'spki',format:'pem'}));
    await put('resources/host/dist/client/release-info.json',JSON.stringify(release));
    await put('resources/host/installation.json',JSON.stringify({format:1,application:'mac-butler',channel,buildId:release.buildId}));
  }
  await put('resources/cloustra-windows-update-public.pem', keys.publicKey.export({type: 'spki', format: 'pem'}));
  await put('windows-build.json', JSON.stringify({format: 1, platform: 'win32', arch: 'x64', entry: 'Cloustra.exe', release}));
  const payload = JSON.stringify({format: 1, platform: 'win32', arch: 'x64', version, ...release, files: await inventory(app)});
  await writeFile(join(root, 'Cloustra-Windows-update.json'), JSON.stringify({format: 1, payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString('base64')}));
  const iscc = process.argv.find(value => value.startsWith('--iscc='))?.slice('--iscc='.length);
  const result = await packageWindowsInstaller({appDirectory: app, outputDirectory: join(root, 'installer'), iscc, packageIdentifier: identity});
  const hostData = join(root, 'host-data'), desktopData = join(root, 'desktop-data');
  await mkdir(hostData); await mkdir(desktopData);
  await writeFile(join(hostData, 'identity.txt'), 'keep original host identity');
  await writeFile(join(desktopData, 'tabs.txt'), 'keep original desktop state');
  if (!installerOnly) execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(result.directory, 'Install-WithWinGet.ps1'), '-PackageDirectory', result.directory, '-ValidateOnly'], {stdio: 'inherit', windowsHide: true, timeout: 45000});
  const arguments_ = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', '/TASKS=!desktopicon', '/DIR=' + install];
  if (process.argv.includes('--winget') || repository) {
    let source = ['-PackageDirectory', result.directory];
    if (repository) {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw Error('Invalid private test repository.');
      const privateRepo = execFileSync('gh', ['api', 'repos/' + repository, '--jq', '.private'], {encoding: 'utf8', windowsHide: true}).trim();
      if (privateRepo !== 'true') throw Error('A private test repository is required.');
      temporaryRelease = 'cloustra-installer-smoke-' + randomUUID();
      execFileSync('gh', ['release', 'create', temporaryRelease, '--repo', repository, '--draft', '--prerelease', '--title', 'Temporary synthetic installer smoke', '--notes', 'Isolated installation test; not an application release.'], {stdio: 'inherit', windowsHide: true, timeout: 120000});
      execFileSync('gh', ['release', 'upload', temporaryRelease, result.installer, join(result.directory, 'Cloustra-WinGet.json'), '--repo', repository], {stdio: 'inherit', windowsHide: true, timeout: 120000});
      source = ['-Repository', repository, '-Tag', temporaryRelease];
    }
    execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(result.directory, 'Install-WithWinGet.ps1'), ...source, '-InstallDirectory', install, '-ExpectedInstallerSha256', result.sha256, '-EnableLocalManifest'], {stdio: 'inherit', windowsHide: true, timeout: 120000});
  } else {
    execFileSync(result.installer, arguments_, {stdio: 'inherit', windowsHide: true, timeout: 60000});
  }
  installed = true;
  assert.equal(await hashInstaller(join(install, 'Cloustra.exe')), await hashInstaller(join(app, 'Cloustra.exe')));
  assert.equal(await readFile(join(install, longFile), 'utf8'), 'long-path installer fixture');
  const registration = JSON.parse(powershell('Get-ItemProperty -LiteralPath ' + quote(registryPath) + ' | Select-Object DisplayName,DisplayVersion,InstallLocation | ConvertTo-Json'));
  assert.equal(registration.DisplayVersion, version);
  assert.equal(registration.DisplayName, identity);
  assert.equal(resolve(registration.InstallLocation).toLowerCase(), install.toLowerCase());
  if (stable) {
    // Updating must stage the complete signed payload while the application is
    // registered, without modifying its registration, shortcuts or uninstaller.
    const stage = join(root, 'Cloustra-Update-Payload');
    const args = [...arguments_.slice(0,-1), '/CLOUSTRA_STAGE=1', '/DIR=' + stage];
    execFileSync(result.installer, args, {windowsHide: true, timeout: 60000});
    await verifyTree(stage, JSON.parse(payload).files);
    await assert.rejects(readFile(join(stage + '-uninstall', 'unins000.exe')), error => error.code === 'ENOENT');
    assert.equal(powershell('(Get-ItemProperty -LiteralPath ' + quote(registryPath) + ').InstallLocation'), registration.InstallLocation);
    assert.throws(() => execFileSync(result.installer, args, {stdio: 'pipe', windowsHide: true, timeout: 60000}), error => error.status === 7);
  }
  await writeFile(join(install, 'user-marker.txt'), 'must survive a refused reinstall');
  assert.throws(() => execFileSync(result.installer, arguments_, {stdio: 'pipe', windowsHide: true, timeout: 60000}), error => error.status === 7);
  assert.equal(await readFile(join(install, 'user-marker.txt'), 'utf8'), 'must survive a refused reinstall');
  execFileSync(uninstaller, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], {windowsHide: true, timeout: 60000});
  installed = false;
  assert.equal(powershell('Test-Path -LiteralPath ' + quote(registryPath)), 'False');
  await assert.rejects(readFile(join(install, longFile)), error => error.code === 'ENOENT');
  assert.equal(await readFile(join(hostData, 'identity.txt'), 'utf8'), 'keep original host identity');
  assert.equal(await readFile(join(desktopData, 'tabs.txt'), 'utf8'), 'keep original desktop state');
  assert.equal(await readFile(join(install, 'user-marker.txt'), 'utf8'), 'must survive a refused reinstall');
  console.log('PASS: compiled fixture; ' + (installerOnly ? '' : 'WinGet validation; ') + (stable ? 'update staging; ' : '') + 'per-user install and registration; long paths; existing-directory refusal; uninstall preserves unowned files and separate data.');
} finally {
  if (temporaryRelease) {
    try { execFileSync('gh', ['release', 'delete', temporaryRelease, '--repo', repository, '--yes'], {stdio: 'inherit', windowsHide: true, timeout: 120000}); }
    catch { console.error('Retain temporary test release for inspection: ' + temporaryRelease); }
  }
  if (installed) {
    try { execFileSync(uninstaller, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], {windowsHide: true, timeout: 60000}); installed = false; } catch { console.error('Fixture uninstall failed; retain ' + root); }
  }
  if (!resolve(root).startsWith(verificationRoot + sep)) throw Error('Unsafe fixture cleanup path.');
  if (!installed) await rm(root, {recursive: true, force: true, maxRetries: 20, retryDelay: 250});
}
