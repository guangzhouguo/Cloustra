import {createHash} from 'node:crypto';
import {createReadStream, existsSync} from 'node:fs';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {externalWindowsPublicKey} from './windows-update-package.mjs';
import {validateWindowsPayload, verifyManifest, verifyTree} from '../native/desktop/windows-update/files.mjs';
import {windowsProduct} from '../native/desktop/windows-product.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const installerIdentity = Object.freeze({
  packageIdentifier: 'Cloustra.Development',
  packageName: 'Cloustra Development',
  publisher: 'Cloustra',
  productCode: 'Cloustra.Development_is1',
});

function identifyInstaller(identifier) {
  const match = /^Cloustra\.(Development|Desktop)(?:\.Smoke[a-f0-9]{8,24})?$/.exec(identifier);
  if (!match) throw Error('Invalid Windows installer identity or metadata.');
  const channel = match[1] === 'Desktop' ? 'stable' : 'development';
  const product = windowsProduct(channel);
  return {channel, name: identifier === product.identifier ? product.name : identifier};
}

export async function hashInstaller(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function validateInstallerMetadata(metadata) {
  const product = identifyInstaller(metadata?.packageIdentifier);
  if (metadata?.format !== 1 || metadata.packageName !== product.name || metadata.publisher !== 'Cloustra'
    || metadata.productCode !== metadata.packageIdentifier + '_is1'
    || !/^\d+\.\d+\.\d+$/.test(metadata.packageVersion)
    || metadata.installer !== 'Cloustra-' + metadata.packageVersion + '-Windows-x64-Setup.exe'
    || !/^[a-f0-9]{64}$/.test(metadata.sha256)) {
    throw Error('Invalid Cloustra Windows installer metadata.');
  }
  return metadata;
}

export function winGetManifest(metadata, installerUrl) {
  validateInstallerMetadata(metadata);
  const url = new URL(installerUrl);
  if (url.username || url.password || url.hash || url.search
    || !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))) {
    throw Error('Installer URL must use HTTPS or the local 127.0.0.1 download bridge.');
  }
  const quote = value => JSON.stringify(value);
  return [
    '# yaml-language-server: $schema=https://aka.ms/winget-manifest.singleton.1.6.0.schema.json',
    'PackageIdentifier: ' + quote(metadata.packageIdentifier),
    'PackageVersion: ' + quote(metadata.packageVersion),
    'PackageLocale: en-US',
    'Publisher: ' + quote(metadata.publisher),
    'PackageName: ' + quote(metadata.packageName),
    'License: Proprietary',
    'ShortDescription: Cloustra desktop for Windows',
    'InstallerType: inno',
    'Scope: user',
    'MinimumOSVersion: 10.0.0.0',
    'UpgradeBehavior: deny',
    'InstallModes:',
    '  - interactive',
    '  - silent',
    '  - silentWithProgress',
    'InstallerSwitches:',
    '  Silent: /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-',
    '  SilentWithProgress: /SILENT /SUPPRESSMSGBOXES /NORESTART /SP-',
    '  InstallLocation: ' + quote('/DIR="<INSTALLPATH>"'),
    '  Log: ' + quote('/LOG="<LOGPATH>"'),
    'AppsAndFeaturesEntries:',
    '  - DisplayName: ' + quote(metadata.packageName),
    '    Publisher: ' + quote(metadata.publisher),
    '    ProductCode: ' + quote(metadata.productCode),
    'Installers:',
    '  - Architecture: x64',
    '    InstallerUrl: ' + quote(url.href),
    '    InstallerSha256: ' + metadata.sha256,
    '    ProductCode: ' + quote(metadata.productCode),
    'ManifestType: singleton',
    'ManifestVersion: 1.6.0',
    '',
  ].join('\n');
}

export function installerDefinitions({appDirectory, outputDirectory, version, packageIdentifier = installerIdentity.packageIdentifier}) {
  const product = identifyInstaller(packageIdentifier);
  const values = {
    CloustraSource: resolve(appDirectory),
    CloustraOutput: resolve(outputDirectory),
    CloustraVersion: version,
    CloustraAppId: packageIdentifier,
    CloustraAppName: product.name,
    CloustraShortcutName: product.name,
  };
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw Error('Invalid installer version or identity.');
  }
  return Object.entries(values).map(([key, value]) => {
    if (/[\r\n\x00]/.test(value)) throw Error('Invalid Inno Setup definition.');
    return '#define ' + key + ' "' + value.replaceAll('"', '""') + '"';
  }).join('\n') + '\n';
}

export function findInnoCompiler(explicit) {
  const candidates = [explicit, process.env.CLOUSTRA_ISCC];
  for (const prefix of [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'), process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
    if (prefix) candidates.push(join(prefix, 'Inno Setup 7', 'ISCC.exe'));
  }
  try { candidates.push(execFileSync('where.exe', ['ISCC.exe'], {encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']}).trim().split(/\r?\n/)[0]); } catch {}
  const found = candidates.find(path => path && existsSync(path));
  if (!found) throw Error('Install Inno Setup (winget install -e --id JRSoftware.InnoSetup), or pass --iscc=<ISCC.exe>.');
  return resolve(found);
}

export async function readWindowsPackage(appDirectory, {externalSigning = false} = {}) {
  const metadata = JSON.parse(await readFile(join(appDirectory, 'windows-build.json'), 'utf8'));
  const channel = metadata.release?.channel;
  if (metadata.format !== 1 || metadata.platform !== 'win32' || metadata.arch !== 'x64'
    || metadata.entry !== 'Cloustra.exe' || !['stable','development'].includes(channel)) {
    throw Error('Expected a complete Windows x64 package.');
  }
  const manifestPath = join(appDirectory, '..', 'Cloustra-Windows-update.json');
  const publicKey = await readFile(join(appDirectory, 'resources/cloustra-windows-update-public.pem'));
  if (externalSigning && (channel !== 'stable' || existsSync(manifestPath))) throw Error('Invalid external signing input.');
  const signed = externalSigning
    ? validateWindowsPayload(await readFile(join(appDirectory, '..', 'Cloustra-Windows-payload.json'), 'utf8'), channel)
    : verifyManifest(JSON.parse(await readFile(manifestPath, 'utf8')), publicKey, channel);
  if (channel === 'stable') {
    const signingDirectory = process.env.CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR;
    const trusted = externalSigning ? await externalWindowsPublicKey() : signingDirectory && await readFile(join(signingDirectory,'public.pem'));
    if (!trusted || !publicKey.equals(trusted)) throw Error('Windows stable release signing identity mismatch.');
    const files = ['dist/client/release-info.json','dist/server/release-info.json','installation.json'];
    const [client,server,install] = await Promise.all(files.map(async file=>JSON.parse(await readFile(join(appDirectory,'resources/host',file),'utf8'))));
    if (install.format !== 1 || install.application !== 'mac-butler' || [client,server,install].some(info=>info.channel !== channel || info.buildId !== signed.buildId)
      || [metadata.release,client,server].some(info=>info.version !== signed.version || info.tag !== 'v'+signed.version || info.revision !== signed.revision)) throw Error('Stable Windows release identity mismatch.');
  }
  if (signed.buildId !== metadata.release.buildId || signed.revision !== metadata.release.revision) {
    throw Error('Windows package build identity does not match its signed inventory.');
  }
  await verifyTree(appDirectory, signed.files);
  return signed;
}

export async function packageWindowsInstaller({appDirectory, outputDirectory, iscc, installerUrl, packageIdentifier, expectedRelease, externalSigning = false}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Build the installer on Windows x64.');
  appDirectory = resolve(appDirectory);
  outputDirectory = resolve(outputDirectory);
  const within = relative(appDirectory, outputDirectory).toLowerCase();
  if (!within || (!isAbsolute(within) && within !== '..' && !within.startsWith('..' + sep))) {
    throw Error('Installer output must be outside the application package.');
  }
  if (externalSigning && expectedRelease?.channel !== 'stable') throw Error('External Windows signing requires a verified stable checkout.');
  const signed = await readWindowsPackage(appDirectory, {externalSigning});
  if (expectedRelease && (signed.channel !== expectedRelease.channel || signed.buildId !== expectedRelease.buildId || signed.revision !== expectedRelease.revision || signed.version !== expectedRelease.version)) throw Error('Installer input must match the verified release for this checkout.');
  packageIdentifier ??= windowsProduct(signed.channel).identifier;
  const product = identifyInstaller(packageIdentifier);
  if (product.channel !== signed.channel) throw Error('Installer identity must match the signed release channel.');
  const compiler = findInnoCompiler(iscc);
  const definitions = installerDefinitions({appDirectory, outputDirectory, version: signed.version, packageIdentifier});
  await mkdir(outputDirectory, {recursive: false});
  const script = join(outputDirectory, 'Cloustra.iss');
  await writeFile(script, '\ufeff' + definitions + await readFile(join(root, 'scripts/windows/Cloustra.iss'), 'utf8'));
  execFileSync(compiler, ['/Qp', script], {stdio: 'inherit', windowsHide: true});
  const installer = 'Cloustra-' + signed.version + '-Windows-x64-Setup.exe';
  const installerPath = join(outputDirectory, installer);
  if (externalSigning) {
    // The detached signer receives only the installer and inventory. Ensure
    // that actual extraction reproduces that exact inventory before handoff.
    const work = await mkdtemp(join(outputDirectory, 'verify-'));
    const stage = join(work, 'Cloustra-Update-Payload');
    try {
      execFileSync(installerPath, ['/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-','/CLOUSTRA_STAGE=1','/DIR=' + stage],
        {windowsHide: true, timeout: 15 * 60_000});
      await verifyTree(stage, signed.files);
    } finally {
      await rm(work, {recursive: true, force: true, maxRetries: 5});
    }
  }
  const sha256 = await hashInstaller(installerPath);
  const metadata = validateInstallerMetadata({
    format: 1, ...installerIdentity, packageIdentifier, packageName: product.name, productCode: packageIdentifier + '_is1',
    packageVersion: signed.version, buildId: signed.buildId, installer, sha256,
  });
  await writeFile(installerPath + '.sha256', sha256 + '  ' + installer + '\n');
  await writeFile(join(outputDirectory, 'Cloustra-WinGet.json'), JSON.stringify(metadata, null, 2) + '\n');
  await copyFile(join(root, 'scripts/windows/Install-WithWinGet.ps1'), join(outputDirectory, 'Install-WithWinGet.ps1'));
  await writeFile(join(outputDirectory, 'Install-WithWinGet.cmd'), '@echo off\r\npowershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-WithWinGet.ps1" -PackageDirectory "%~dp0." -EnableLocalManifest\r\nif errorlevel 1 pause\r\n');
  if (installerUrl) {
    await mkdir(join(outputDirectory, 'winget'));
    await writeFile(join(outputDirectory, 'winget', packageIdentifier + '.yaml'), winGetManifest(metadata, installerUrl));
  }
  return {directory: outputDirectory, installer: installerPath, sha256, buildId: signed.buildId};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('--help')) {
      console.log('npm run package:windows:installer -- [--stable [--external-signing]] [--app-dir=<complete package>] [--out-dir=<new directory>] [--iscc=<ISCC.exe>] [--installer-url=<controlled HTTPS URL>]');
      process.exit(0);
    }
    const argument = name => process.argv.slice(2).find(value => value.startsWith(name + '='))?.slice(name.length + 1);
    const stable = process.argv.includes('--stable');
    const {assertStablePackage, assertDevelopmentBuild} = await import('./release-lib.mjs');
    const release = stable ? assertStablePackage(root) : undefined;
    const appDirectory = argument('--app-dir') ?? join(root, '.local/windows-build', (release ?? assertDevelopmentBuild(root)).buildId, windowsProduct(stable?'stable':'development').name + '-win32-x64');
    const outputDirectory = argument('--out-dir') ?? join(appDirectory, '..', 'installer');
    console.log(JSON.stringify(await packageWindowsInstaller({appDirectory, outputDirectory, iscc: argument('--iscc'), installerUrl: argument('--installer-url'), expectedRelease:release, externalSigning:process.argv.includes('--external-signing')})));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
