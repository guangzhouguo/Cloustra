import { createServer, type Server } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import type { createApp } from '../src/server/app.js';
import type { Store } from '../src/server/store.js';
import type { Applications } from '../src/server/applications.js';
import type { CodexAdapter } from '../src/server/adapters/codex.js';
import type { CodexSidebarReader } from '../src/server/adapters/codex-sidebar.js';
import type { OrchestrationService } from '../src/server/orchestration/service.js';

const execute = promisify(execFile);
const failure = (code: string) => Object.assign(new Error(code), { code });
const kind = 'mac-butler-orchestration-preview-v1';
export interface PreviewModules {
  createApp: typeof createApp;
  Store: typeof Store;
  Applications: typeof Applications;
  CodexAdapter: typeof CodexAdapter;
  CodexSidebarReader: typeof CodexSidebarReader;
  OrchestrationService: typeof OrchestrationService;
}
export interface PreviewOptions {
  /** Explicitly owned services for a retained, isolated end-to-end preview. close() also closes them. */
  service?: OrchestrationService;
  superagent?: import('../src/server/orchestration/superagent/service.js').SuperagentService;
  codeProduct?: import('../src/server/orchestration/code-product.js').CodeProductService;
  projectRoot: string;
  dataDir: string;
  port?: number;
  codexBin?: string;
  /** Offline tests may inject the same source modules and a fake remote adapter. */
  modules?: PreviewModules;
  adapterFactory?: ConstructorParameters<typeof OrchestrationService>[0]['adapterFactory'];
}
export interface PreviewManifest {
  kind: typeof kind;
  projectRoot: string;
  dataDir: string;
  invocationId: string;
  pid: number;
  startTime: string;
  executable: string;
  compiledBuildId: string | null;
  url: string;
  startedAt: string;
  closedAt: string | null;
  cleanupErrorCode: string | null;
}
export function savePrivateJson(path: string, value: unknown): void {
  const temporary = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}
/** Never adopt an existing P1/P2 run, user home, or unrelated directory. */
export function preparePreviewDirectory(dataDir: string, projectRoot: string): string {
  if (!isAbsolute(dataDir) || !isAbsolute(projectRoot)) throw failure('PREVIEW_ABSOLUTE_PATH_REQUIRED');
  const directory = resolve(dataDir), root = realpathSync(projectRoot);
  for (let current = directory; ; current = dirname(current)) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw failure('PREVIEW_SYMLINK_REJECTED');
    if (current !== directory && (existsSync(join(current, 'run.json')) || existsSync(join(current, 'orchestration.sqlite')))) {
      throw failure('PREVIEW_EXISTING_RUN_REJECTED');
    }
    if (dirname(current) === current) break;
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw failure('PREVIEW_PRIVATE_DIRECTORY_REQUIRED');
  const marker = join(directory, 'preview-owner.json');
  if (existsSync(marker)) {
    const info = lstatSync(marker);
    if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid?.() || (info.mode & 0o077) || info.size > 8192) throw failure('PREVIEW_INVALID_OWNER');
    const prior = JSON.parse(readFileSync(marker, 'utf8'));
    if (prior.kind !== kind || prior.projectRoot !== root || prior.dataDir !== directory) throw failure('PREVIEW_INVALID_OWNER');
  } else {
    if (readdirSync(directory).length) throw failure('PREVIEW_NONEMPTY_DIRECTORY_REJECTED');
    writeFileSync(marker, JSON.stringify({ kind, projectRoot: root, dataDir: directory }) + '\n', { flag: 'wx', mode: 0o600 });
  }
  return directory;
}
async function compiledModules(projectRoot: string): Promise<PreviewModules> {
  const load = (name: string) => import(pathToFileURL(join(projectRoot, 'dist/server/server', name + '.js')).href);
  const [app, store, applications, codex, sidebar, orchestration] = await Promise.all([
    load('app'), load('store'), load('applications'), load('adapters/codex'),
    load('adapters/codex-sidebar'), load('orchestration/service'),
  ]);
  return { createApp: app.createApp, Store: store.Store, Applications: applications.Applications,
    CodexAdapter: codex.CodexAdapter, CodexSidebarReader: sidebar.CodexSidebarReader,
    OrchestrationService: orchestration.OrchestrationService };
}
export async function startOrchestrationPreview(options: PreviewOptions): Promise<{
  url: string; manifest: PreviewManifest; service: OrchestrationService; close(): Promise<void>;
}> {
  const projectRoot = realpathSync(options.projectRoot);
  const port = options.port ?? 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535 || port > 0 && port < 1024) throw failure('PREVIEW_INVALID_PORT');
  if (!existsSync(join(projectRoot, 'dist/client/index.html'))) throw failure('PREVIEW_CLIENT_BUILD_REQUIRED');
  const dataDir = preparePreviewDirectory(options.dataDir, projectRoot);
  let compiledBuildId: string | null = null;
  if (!options.modules) {
    const clientRelease = JSON.parse(readFileSync(join(projectRoot, 'dist/client/release-info.json'), 'utf8'));
    const serverRelease = JSON.parse(readFileSync(join(projectRoot, 'dist/server/release-info.json'), 'utf8'));
    if (!clientRelease.buildId || JSON.stringify(clientRelease) !== JSON.stringify(serverRelease)) throw failure('PREVIEW_BUILD_MISMATCH');
    compiledBuildId = clientRelease.buildId;
  }
  const modules = options.modules ?? await compiledModules(projectRoot);
  const empty = join(dataDir, 'empty-sources');
  mkdirSync(empty, { recursive: true, mode: 0o700 });
  // The service owns its own instance lock, so its data root is deliberately separate.
  const service = options.service ?? new modules.OrchestrationService({
    dataDir: join(dataDir, 'orchestration'), codexBin: options.codexBin, adapterFactory: options.adapterFactory,
  });
  let state: Store | undefined, server: Server | undefined, application: ReturnType<typeof createApp> | undefined;
  let manifest: PreviewManifest | undefined, closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    let closeError: unknown;
    const stopped = server ? new Promise<void>(resolveStop => {
      server!.close(() => resolveStop()); server!.closeIdleConnections();
    }) : Promise.resolve();
    try { await options.superagent?.close();await options.codeProduct?.close();await service.close(); } catch (error) { closeError = error; }
    application?.locals.closeUploadTransfers?.();
    state?.close();
    // Chrome may hold speculative TCP connections or an incomplete request
    // after reload. closeIdleConnections() does not cover those sockets.
    // Model/controller cleanup has finished; close only this HTTP server's
    // remaining connections instead of waiting for the browser to disconnect.
    server?.closeAllConnections();
    await stopped;
    if (manifest) {
      manifest.closedAt = new Date().toISOString();
      manifest.cleanupErrorCode = closeError ? 'PREVIEW_SERVICE_CLOSE_FAILED' : null;
      savePrivateJson(join(dataDir, 'preview-manifest.json'), manifest);
      savePrivateJson(join(dataDir, 'previews', manifest.invocationId + '.json'), manifest);
    }
    if (closeError) throw failure('PREVIEW_SERVICE_CLOSE_FAILED');
  })();
  try {
    state = new modules.Store(join(dataDir, 'preview-state.sqlite'));
    chmodSync(join(dataDir, 'preview-state.sqlite'), 0o600);
    const adapter = new modules.CodexAdapter({ codexHome: empty });
    const applications = new modules.Applications({ projectRoot, dataDir, sources: { codex: adapter },
      environment: { MAC_BUTLER_RELEASE_CHANNEL: 'development', CODEX_HOME: empty }, exists: () => false,
      launch: async () => { throw failure('PREVIEW_LEGACY_ACTION_DISABLED'); } });
    application = modules.createApp({
      projectRoot, dataDir, store: state, adapter, applications, orchestration: service, codeProduct:options.codeProduct,superagent:options.superagent,
      codexSidebar: new modules.CodexSidebarReader({ codexHome: empty }),
      hostFilesHome: empty, paintHome: empty, credentialConfigured: false,
      token: randomBytes(32).toString('hex'),
      runtime: { send: async () => { throw failure('PREVIEW_LEGACY_ACTION_DISABLED'); }, stop: async () => {}, close: async () => {} },
    });
    // createApp remains the production authorization and routing boundary.
    // This outer gate removes unrelated mutations/file surfaces from the preview.
    const gate = express();
    const allowedReads = new Set(['/api/health', '/api/bootstrap', '/api/apps', '/api/mobile/access',
      '/api/apps/codex/sidebar', '/api/apps/codex/bridge', '/api/host/capabilities']);
    gate.use((request, response, next) => {
      if (!request.path.startsWith('/api/')) return next();
      const orchestration = /^\/api\/orchestration(?:\/|$)/.test(request.path);
      if (orchestration || request.method === 'GET' && allowedReads.has(request.path)) return next();
      response.status(403).json({ error: '独立预览仅开放多 Agent 协作。', code: 'PREVIEW_ROUTE_DISABLED' });
    });
    gate.use(application);
    server = createServer(gate);
    await new Promise<void>((resolveListen, reject) => {
      server!.once('error', reject); server!.listen(port, '127.0.0.1', resolveListen);
    });
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1') throw failure('PREVIEW_INVALID_LISTENER');
    const identity = await execute('/bin/ps', ['-p', String(process.pid), '-o', 'lstart='], { timeout: 3000, maxBuffer: 1024 });
    const url = `http://127.0.0.1:${address.port}`;
    manifest = { kind, projectRoot, dataDir, invocationId: randomUUID(), pid: process.pid,
      startTime: identity.stdout.trim().replace(/\s+/g, ' '), executable: process.execPath, compiledBuildId,
      url, startedAt: new Date().toISOString(), closedAt: null, cleanupErrorCode: null };
    mkdirSync(join(dataDir, 'previews'), { mode: 0o700, recursive: true });
    savePrivateJson(join(dataDir, 'preview-manifest.json'), manifest);
    savePrivateJson(join(dataDir, 'previews', manifest.invocationId + '.json'), manifest);
    return { url, manifest, service, close };
  } catch (error) { await close(); throw error; }
}
async function main() {
  const args = process.argv.slice(2);
  const take = (name: string) => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
  const dataDir = take('--data-dir');
  if (!dataDir || args.some((value, i) => i % 2 === 0 && !['--data-dir', '--port', '--codex', '--root'].includes(value)) || args.length % 2) {
    throw failure('Usage: orchestration-ui-preview.ts --data-dir /new/private/path [--port 0] [--codex /absolute/codex] [--root /checkout]');
  }
  const preview = await startOrchestrationPreview({
    projectRoot: take('--root') ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'),
    dataDir, port: Number(take('--port') ?? '0'), codexBin: take('--codex'),
  });
  process.stdout.write(JSON.stringify({ event: 'preview.ready', url: preview.url, pid: process.pid }) + '\n');
  const stop = () => { void preview.close().then(() => { process.exitCode = 0; },
    () => { process.stderr.write('PREVIEW_SERVICE_CLOSE_FAILED\n'); process.exitCode = 1; }); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch(error => { process.stderr.write((typeof error?.code === 'string' ? error.code : 'PREVIEW_FAILED') + '\n'); process.exitCode = 1; });
}
