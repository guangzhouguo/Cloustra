import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { assertLeadSkill, loadLeadSkill, type LoadedLeadSkill } from '../src/server/orchestration/lead-skill.js';
// @ts-ignore Existing release tooling is plain Node ESM.
import { verifyDirectory } from '../scripts/release-lib.mjs';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const sourcePath = resolve('skills/multi-agent-lead/SKILL.md');
const sourceV2Path = resolve('skills/multi-agent-lead-v2/SKILL.md');
const sourceV3Path = resolve('skills/multi-agent-lead-v3/SKILL.md');
const sourceV4Path = resolve('skills/multi-agent-lead-v4/SKILL.md');
const versions = [1, 2, 3, 4] as const;
const loaderPath = resolve('src/server/orchestration/lead-skill.ts');
const compileLoader = () => stripTypeScriptTypes(readFileSync(loaderPath, 'utf8'));
function temp() { const root = mkdtempSync(join(tmpdir(), 'butler-lead-skill-')); roots.push(root); return root; }
function compiledFixture() {
  const root = temp(), directory = join(root, 'server/orchestration'), file = join(directory, 'lead-skill.js');
  const asset = join(directory, 'skills/multi-agent-lead/SKILL.md');
  const assetV2 = join(directory, 'skills/multi-agent-lead-v2/SKILL.md');
  const assetV3 = join(directory, 'skills/multi-agent-lead-v3/SKILL.md');
  const assetV4 = join(directory, 'skills/multi-agent-lead-v4/SKILL.md');
  mkdirSync(dirname(asset), { recursive: true }); writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(file, compileLoader()); cpSync(sourcePath, asset);
  mkdirSync(dirname(assetV2), { recursive: true }); cpSync(sourceV2Path, assetV2);
  mkdirSync(dirname(assetV3), { recursive: true }); cpSync(sourceV3Path, assetV3);
  mkdirSync(dirname(assetV4), { recursive: true }); cpSync(sourceV4Path, assetV4);
  return { root, directory, file, assets: { 1: asset, 2: assetV2, 3: assetV3, 4: assetV4 } };
}
function invoke(file: string, environment?: NodeJS.ProcessEnv, version?: number | string) {
  return spawnSync(process.execPath, ['--input-type=module', '-e',
    `const {loadLeadSkill}=await import(process.argv[1]);try{console.log(JSON.stringify(process.argv[2]==='default'?loadLeadSkill():loadLeadSkill(JSON.parse(process.argv[2]))))}catch(e){console.log(JSON.stringify({code:e.code}));process.exitCode=1}`, pathToFileURL(file).href, version === undefined ? 'default' : JSON.stringify(version)],
  { encoding: 'utf8', env: environment ?? process.env });
}

describe('fixed lead skill asset and persisted descriptor', () => {
  it('loads exactly the source asset and detects a persisted policy mismatch', () => {
    const bytes = readFileSync(sourcePath), loaded = loadLeadSkill();
    expect(loaded.sha256).toBe('774f19b0ae61f99b1b0454cf201db8bac27cc1e223e5a1a8b77332a3241eab5c');
    expect(loaded).toEqual({ id: 'multi-agent-lead', version: 1, sha256: createHash('sha256').update(bytes).digest('hex'), content: bytes.toString('utf8') });
    expect(assertLeadSkill(loaded)).toEqual(loaded);
    expect(() => assertLeadSkill({ ...loaded, sha256: '0'.repeat(64) })).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    expect(() => assertLeadSkill(loaded, { ...loaded, content: loaded.content + '\nchanged' })).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    expect(() => assertLeadSkill({ ...loaded, version: 2 } as unknown as LoadedLeadSkill)).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
  });
  it('selects v2 only explicitly and validates a stored v2 descriptor against its own package', () => {
    const loaded = loadLeadSkill(2), bytes = readFileSync(sourceV2Path);
    expect(loaded.sha256).toBe('42187d210e1819e96e6ea7280c02e4bcf90ae0633adf16883433cd96f1de7639');
    expect(loaded).toEqual({ id: 'multi-agent-lead', version: 2, sha256: createHash('sha256').update(bytes).digest('hex'), content: bytes.toString('utf8') });
    expect(assertLeadSkill(loaded)).toEqual(loaded);
    expect(() => assertLeadSkill(loaded, loadLeadSkill())).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    expect(() => assertLeadSkill(loadLeadSkill(), loaded)).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    expect(() => assertLeadSkill({ ...loaded, version: 4 } as unknown as LoadedLeadSkill)).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    expect(loadLeadSkill()).toEqual(loadLeadSkill(1));
  });
  it('loads v3 explicitly and rejects historical policy substitution in either direction', () => {
    const loaded = loadLeadSkill(3), bytes = readFileSync(sourceV3Path);
    expect(loaded).toEqual({ id: 'multi-agent-lead', version: 3, sha256: createHash('sha256').update(bytes).digest('hex'), content: bytes.toString('utf8') });
    expect(assertLeadSkill(loaded)).toEqual(loaded);
    for (const version of [1, 2] as const) {
      expect(() => assertLeadSkill(loaded, loadLeadSkill(version))).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
      expect(() => assertLeadSkill(loadLeadSkill(version), loaded)).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
      expect(() => assertLeadSkill({ ...loaded, version })).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    }
    expect(() => assertLeadSkill(loaded, { ...loaded, content: loaded.content + '\nchanged' })).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    expect(loadLeadSkill()).toEqual(loadLeadSkill(1));
  });
  it('loads v4 explicitly while preserving exact historical policy bytes and rejecting cross-version substitution', () => {
    const loaded = loadLeadSkill(4), bytes = readFileSync(sourceV4Path);
    expect(loadLeadSkill(3).sha256).toBe('b8cf50e4d3bfc0e25df653e5378bdf44f4f59f19dbdd422940656ef52f38acf9');
    expect(loaded).toEqual({ id: 'multi-agent-lead', version: 4, sha256: createHash('sha256').update(bytes).digest('hex'), content: bytes.toString('utf8') });
    expect(assertLeadSkill(loaded)).toEqual(loaded);
    for (const version of [1, 2, 3] as const) {
      expect(() => assertLeadSkill(loaded, loadLeadSkill(version))).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
      expect(() => assertLeadSkill(loadLeadSkill(version), loaded)).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
      expect(() => assertLeadSkill({ ...loaded, version })).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    }
    expect(() => assertLeadSkill(loaded, { ...loaded, content: loaded.content + '\nchanged' })).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    expect(() => assertLeadSkill({ ...loaded, version: 5 } as unknown as LoadedLeadSkill)).toThrowError('LEAD_SKILL_POLICY_MISMATCH');
    expect(loadLeadSkill()).toEqual(loadLeadSkill(1));
  });
  it.each([undefined, ...versions] as const)('loads version %s from a relocated compiled package with no source checkout', version => {
    const f = compiledFixture(), result = invoke(f.file, undefined, version);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(loadLeadSkill(version ?? 1));
  });
  it.each([5, '4', '../../private-file'])('rejects unsupported version selector %s without path fallback', version => {
    const f = compiledFixture(), result = invoke(f.file, undefined, version);
    expect(result.status).toBe(1); expect(JSON.parse(result.stdout).code).toBe('LEAD_SKILL_VERSION_UNSUPPORTED');
  });
  describe.each(versions)('version %i', version => {
  it.each(['missing', 'oversized', 'invalid_utf8', 'nul', 'asset_symlink', 'directory_symlink'] as const)('fails closed for a %s compiled asset without falling back to other versions or global skills', kind => {
    const f = compiledFixture(), asset = f.assets[version];
    const globalHome = join(f.root, 'fake-home'), globalSkill = join(globalHome, 'skills/multi-agent-lead/SKILL.md');
    mkdirSync(dirname(globalSkill), { recursive: true }); cpSync(sourcePath, globalSkill);
    for (const [name, source] of [['multi-agent-lead-v2', sourceV2Path], ['multi-agent-lead-v3', sourceV3Path], ['multi-agent-lead-v4', sourceV4Path]]) {
      const alternative = join(globalHome, 'skills', name, 'SKILL.md');
      mkdirSync(dirname(alternative), { recursive: true }); cpSync(source, alternative);
    }
    if (kind === 'missing') rmSync(asset);
    if (kind === 'oversized') writeFileSync(asset, Buffer.alloc(24 * 1024 + 1, 65));
    if (kind === 'invalid_utf8') writeFileSync(asset, Buffer.from([0xc3, 0x28]));
    if (kind === 'nul') writeFileSync(asset, 'a\0b');
    if (kind === 'asset_symlink') { rmSync(asset); symlinkSync(globalSkill, asset); }
    if (kind === 'directory_symlink') { rmSync(dirname(asset), { recursive: true }); symlinkSync(dirname(globalSkill), dirname(asset)); }
    const result = invoke(f.file, { ...process.env, HOME: globalHome, CODEX_HOME: globalHome }, version);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).code).toBe(kind === 'missing' ? 'LEAD_SKILL_MISSING' : kind === 'oversized' ? 'LEAD_SKILL_SIZE_INVALID'
      : kind === 'asset_symlink' || kind === 'directory_symlink' ? 'LEAD_SKILL_UNSAFE_ASSET' : 'LEAD_SKILL_ENCODING_INVALID');
    for (const otherVersion of versions.filter(value => value !== version)) {
      const other = invoke(f.file, undefined, otherVersion);
      expect(other.status, other.stderr).toBe(0);
      expect(JSON.parse(other.stdout)).toEqual(loadLeadSkill(otherVersion));
    }
  });
  });
});

it('the real release script packages the fixed skill before sealing its server inventory', () => {
  const root = temp();
  for (const directory of ['scripts', 'node_modules/.bin', 'skills/multi-agent-lead', 'skills/multi-agent-lead-v2', 'skills/multi-agent-lead-v3', 'skills/multi-agent-lead-v4']) mkdirSync(join(root, directory), { recursive: true });
 writeFileSync(join(root,'scripts/stage-document-engine.mjs'),"import {writeFileSync} from 'node:fs';export function stageDocumentEngine(workers,channel){writeFileSync(workers+'/engine.json',channel)}");
  for (const name of ['build-release.mjs','codex-edition.mjs','build-server-entry.mjs', 'build-space-file-io.mjs', 'release-lib.mjs', 'codex-connection-paths.mjs']) cpSync(resolve('scripts', name), join(root, 'scripts', name));
  mkdirSync(join(root,'native/desktop/spaces'),{recursive:true});cpSync(resolve('native/desktop/spaces/file-io.c'),join(root,'native/desktop/spaces/file-io.c'));
  // Native helpers are covered by release-build-clean; this fixture exercises
  // the orchestration assets in the staged, sealed server output.
  writeFileSync(join(root,'scripts/build-meeting-outline.mjs'),'export function buildMeetingOutline() {}');
  writeFileSync(join(root,'scripts/build-host-screen.mjs'),'export function buildHostScreen() {}');
  writeFileSync(join(root,'scripts/build-credential-vault.mjs'),'export function buildCredentialVault() {}');
  writeFileSync(join(root,'scripts/build-mail-vault.mjs'),'export function buildMailVault() {}');
  writeFileSync(join(root,'scripts/build-brain-inference.mjs'),'export function stageBrainInference() {}');
  writeFileSync(join(root,'scripts/build-brain-body.mjs'),'export function stageBrainBody() {return true;}');
  mkdirSync(join(root,'native/desktop/updates'),{recursive:true});
  cpSync(resolve('native/desktop/updates/brain-capabilities.mjs'),join(root,'native/desktop/updates/brain-capabilities.mjs'));
  for(const name of ['copilot/transcribe.swift','room-coordinator/embedding.swift']){mkdirSync(dirname(join(root,'src/server',name)),{recursive:true});cpSync(resolve('src/server',name),join(root,'src/server',name));}
  symlinkSync(resolve('node_modules/zod'), join(root, 'node_modules/zod'));
  symlinkSync(resolve('node_modules/esbuild'),join(root,'node_modules/esbuild'));
  const cli = '@fly-ai/flyai-cli';
  cpSync(resolve('node_modules', cli), join(root, 'node_modules', cli), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({type:'module',version:'0.1.0',
    devDependencies:{[cli]: JSON.parse(readFileSync(resolve('package.json'),'utf8')).devDependencies[cli]}}));
  cpSync(sourcePath, join(root, 'skills/multi-agent-lead/SKILL.md'));
  cpSync(sourceV2Path, join(root, 'skills/multi-agent-lead-v2/SKILL.md'));
  cpSync(sourceV3Path, join(root, 'skills/multi-agent-lead-v3/SKILL.md'));
  cpSync(resolve('skills/cloustra-travel'),join(root,'skills/cloustra-travel'),{recursive:true});
  cpSync(sourceV4Path, join(root, 'skills/multi-agent-lead-v4/SKILL.md'));
  mkdirSync(join(root,'src/shared'),{recursive:true});for(const helper of ['private-files.mjs','desktop-update-work.mjs'])cpSync(resolve('src/shared',helper),join(root,'src/shared',helper));
  for(const name of ['pdf-preview-worker.py','uw-document-worker.py','uw-office-worker.py','paint-patch.py','paint_layered.py','host-setup.mjs','codex-connection-install.mjs','codex-connection-paths.mjs','codex-desktop-relay.mjs','codex-desktop-sidecar.mjs','codex-discovery.mjs','codex-native-proxy.mjs','codex-native-routing.mjs','codex-native-permissions.mjs'])cpSync(resolve('scripts',name),join(root,'scripts',name));
  symlinkSync(resolve('node_modules/ws'),join(root,'node_modules/ws'));mkdirSync(join(root,'dist/chrome-extension'),{recursive:true});writeFileSync(join(root,'dist/chrome-extension/manifest.json'),'{}');
  mkdirSync(join(root,'src/server/orchestration/economics'),{recursive:true});
  for(const name of ['quality','routing','receipt-projection','receipt-reference'])cpSync(resolve('src/server/orchestration/economics',name+'.mjs'),join(root,'src/server/orchestration/economics',name+'.mjs'));
  mkdirSync(join(root,'src/server/orchestration/superagent/upstream'),{recursive:true});
  for(const name of ['LICENSE','manifest.json'])cpSync(resolve('src/server/orchestration/superagent/upstream',name),join(root,'src/server/orchestration/superagent/upstream',name));
  const pluginPath='server/orchestration/dsh-butler-plugin',pluginFiles=['index.js','index.d.ts','file-tools.js','file-tools.d.ts','package.json','cordis.patch.yml'];
  mkdirSync(join(root,'src',pluginPath),{recursive:true});
  for(const name of pluginFiles)cpSync(resolve('src',pluginPath,name),join(root,'src',pluginPath,name));
  writeFileSync(join(root, 'compiled-loader.fixture'), compileLoader());
  // Stub only the expensive compilers. The real release script performs copy,
  // validation and sealing, and the actual transpiled loader runs under Node.
  writeFileSync(join(root, 'node_modules/.bin/vite'), '#!/usr/bin/env node\n' + `
    const fs=require('node:fs');fs.mkdirSync('dist/client',{recursive:true});fs.writeFileSync('dist/client/index.html','synthetic build');fs.writeFileSync('dist/client/release-info.json',process.env.BUTLER_BUILD_RELEASE);
  `, { mode: 0o700 });
  writeFileSync(join(root, 'node_modules/.bin/tsc'), '#!/usr/bin/env node\n' + `
    require('node:fs').mkdirSync(require('node:path').join(process.argv[process.argv.indexOf('--outDir')+1],'server/travel'),{recursive:true});
    const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2),out=args[args.indexOf('--outDir')+1];fs.mkdirSync(path.join(out,'server/orchestration'),{recursive:true});fs.copyFileSync('compiled-loader.fixture',path.join(out,'server/orchestration/lead-skill.js'));fs.writeFileSync(path.join(out,'server/index.js'),'export {};');
  `, { mode: 0o700 });
  const result = spawnSync(process.execPath, [join(root, 'scripts/build-release.mjs'), 'development'], { cwd: root, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  const server = join(root, 'dist/server'), inventory = verifyDirectory(server);
  if(['darwin','linux'].includes(process.platform))expect(inventory['server/web-spaces/space-file-io']).toBe(createHash('sha256').update(readFileSync(join(server,'server/web-spaces/space-file-io'))).digest('hex'));
  expect(inventory['server/orchestration/skills/cloustra-travel/SKILL.md']).toBe(
    createHash('sha256').update(readFileSync(resolve('skills/cloustra-travel/SKILL.md'))).digest('hex'));
  expect(inventory['server/orchestration/skills/multi-agent-lead/SKILL.md']).toBe(loadLeadSkill().sha256);
  expect(inventory['server/orchestration/skills/multi-agent-lead-v2/SKILL.md']).toBe(loadLeadSkill(2).sha256);
  expect(inventory['server/orchestration/skills/multi-agent-lead-v3/SKILL.md']).toBe(loadLeadSkill(3).sha256);
  expect(inventory['server/orchestration/skills/multi-agent-lead-v4/SKILL.md']).toBe(loadLeadSkill(4).sha256);
  expect(readFileSync(join(server,'document-workers/pdf-preview-worker.py'))).toEqual(readFileSync(resolve('scripts/pdf-preview-worker.py')));
  for(const name of pluginFiles){
    const source=readFileSync(resolve('src',pluginPath,name));
    expect(readFileSync(join(server,pluginPath,name))).toEqual(source);
    expect(inventory[pluginPath+'/'+name]).toBe(createHash('sha256').update(source).digest('hex'));
  }
  for(const name of ['quality','routing','receipt-projection','receipt-reference'])expect(readFileSync(join(server,'server/orchestration/economics',name+'.mjs'),'utf8')).toBe(readFileSync(resolve('src/server/orchestration/economics',name+'.mjs'),'utf8'));
  const loaded = invoke(join(server, 'server/orchestration/lead-skill.js'));
  expect(loaded.status, loaded.stderr).toBe(0); expect(JSON.parse(loaded.stdout)).toEqual(loadLeadSkill());
  const loadedV2 = invoke(join(server, 'server/orchestration/lead-skill.js'), undefined, 2);
  expect(loadedV2.status, loadedV2.stderr).toBe(0); expect(JSON.parse(loadedV2.stdout)).toEqual(loadLeadSkill(2));
  const loadedV3 = invoke(join(server, 'server/orchestration/lead-skill.js'), undefined, 3);
  expect(loadedV3.status, loadedV3.stderr).toBe(0); expect(JSON.parse(loadedV3.stdout)).toEqual(loadLeadSkill(3));
  const loadedV4 = invoke(join(server, 'server/orchestration/lead-skill.js'), undefined, 4);
  expect(loadedV4.status, loadedV4.stderr).toBe(0); expect(JSON.parse(loadedV4.stdout)).toEqual(loadLeadSkill(4));
  writeFileSync(join(server, 'server/orchestration/skills/multi-agent-lead/SKILL.md'), 'tampered after sealing');
  expect(() => verifyDirectory(server)).toThrow('Release integrity check failed');
  const asset = join(server, 'server/orchestration/skills/multi-agent-lead/SKILL.md'), unrelated = join(root, 'unrelated-private-file');
  writeFileSync(unrelated, 'untouched'); rmSync(asset); symlinkSync(unrelated, asset);
  const rebuilt = spawnSync(process.execPath, [join(root, 'scripts/build-release.mjs'), 'development'], { cwd: root, encoding: 'utf8' });
  expect(rebuilt.status,rebuilt.stderr).toBe(0); expect(readFileSync(unrelated, 'utf8')).toBe('untouched');
  expect(verifyDirectory(server)['server/orchestration/skills/multi-agent-lead/SKILL.md']).toBe(loadLeadSkill().sha256);
  const source=join(root,'skills/multi-agent-lead/SKILL.md');rmSync(source);symlinkSync(unrelated,source);
  const unsafe = spawnSync(process.execPath, [join(root, 'scripts/build-release.mjs'), 'development'], { cwd: root, encoding: 'utf8' });
  expect(unsafe.status).toBe(1); expect(readFileSync(unrelated, 'utf8')).toBe('untouched');
  expect(verifyDirectory(server)['server/orchestration/skills/multi-agent-lead/SKILL.md']).toBe(loadLeadSkill().sha256);
},60000);
