import { spawnSync } from 'node:child_process';
import {randomUUID} from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {readRelease,runtimeEnvironment} from './release-lib.mjs';
import {startIndependent} from '../native/desktop/updates/independent-process.mjs';
import {windowsProcess,windowsCommandMatches} from './lib/windows-process.mjs';
import {secureDirectory} from '../src/shared/private-files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const release=existsSync(resolve(root,'dist/server/release-info.json'))?readRelease(resolve(root,'dist/server')):null;
const channelEnv=runtimeEnvironment(root,release??{channel:'stable'},process.env);
const local = resolve(channelEnv.MAC_BUTLER_DATA_DIR || resolve(root, '.local'));
const entry = resolve(root, 'dist/server/server/index.js');
const pidFile = resolve(local, 'server.pid');
const identityFile = resolve(local, 'server-process.json');
const lockFile = resolve(local, 'lifecycle.sqlite');
const pausedFile = resolve(local, 'background-paused');
const port = Number(channelEnv.MAC_BUTLER_PORT ?? 4317);
const url = `http://127.0.0.1:${port}`;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
process.umask(0o077);

function readJSON(file) { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } }
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function processInfo(pid) {
  if(process.platform==='win32')return windowsProcess(pid);
  if (!Number.isSafeInteger(pid) || pid < 2) return null;
  const ps = field => {
    const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', `${field}=`], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    return result.status === 0 ? result.stdout.trim() : '';
  };
  const started = ps('lstart'); if (!started) return null;
  let cwd;
  if (process.platform === 'linux') {
    try { cwd = readlinkSync(`/proc/${pid}/cwd`); } catch { return null; }
  } else {
    const cwdResult = spawnSync('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' });
    cwd = cwdResult.stdout?.split('\n').find(line => line.startsWith('n'))?.slice(1);
  }
  // procfs preserves UTF-8 paths; ps under LC_ALL=C replaces them with '?'.
  let command;
  try { command = process.platform === 'linux' ? readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0$/, '').split('\0').join(' ') : ps('command'); }
  catch { return null; }
  return { pid, started, command, uid: ps('uid'), cwd };
}
function matchesOwnProcess(record) {
  if (!record || record.root !== root || record.entry !== entry || record.port !== port) return false;
  const current = processInfo(record.pid);
  if(process.platform==='win32')return current&&current.started===record.started&&!!current.currentSid&&current.uid===current.currentSid&&current.node?.toLowerCase()===record.node?.toLowerCase()&&windowsCommandMatches(current.command,record.node,entry);
  return current && current.started === record.started && current.cwd === root &&
    current.uid === String(process.getuid()) && current.command === `${record.node} ${entry}`;
}
function health(launchId) {
  return new Promise(resolve => {
    const request = get(`${url}/api/health`, { timeout: 5000, agent: false }, response => {
      let body = ''; response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; if (body.length > 8192) { resolve('occupied'); response.destroy(); } });
      response.on('end', () => {
        try {
          const value = JSON.parse(body);
          resolve(response.statusCode === 200 && value.app === 'mac-butler' && value.version === '0.1.0' && value.mode === 'local' && typeof launchId==='string' && value.launchId===launchId ? 'ready' : 'occupied');
        } catch { resolve('occupied'); }
      });
      response.on('error', () => resolve('unavailable'));
    });
    request.on('timeout', () => { request.destroy(); resolve('unavailable'); });
    request.on('error', error => resolve(error.code === 'ECONNREFUSED' ? 'absent' : 'unavailable'));
  });
}
function acquireLock() {
  const database = new DatabaseSync(lockFile);
  try {
    database.exec('PRAGMA busy_timeout = 12000; BEGIN EXCLUSIVE;');
    return database;
  } catch (error) {
    database.close();
    throw new Error(`无法取得启动器锁，另一个操作可能仍在运行：${error.message}`);
  }
}
async function start() {
  const recorded=readJSON(identityFile);
  const status = await health(recorded?.launchId);
  if (status === 'ready') {
    const record=readJSON(identityFile);
    if(!matchesOwnProcess(record))throw Error(`端口 ${port} 由另一实例占用，未连接或停止该服务。请从原应用停止后台后重试。`);
    if((record.buildId??null)!==(release?.buildId??null))throw Error('后台仍是旧版本。请在应用菜单选择“退出并停止后台”，再重新打开当前版本。');
    console.log(`云舱已运行：${url}`); return;
  }
  if (status === 'occupied'||status==='unavailable') throw new Error(`端口 ${port} 已有服务，但未通过云舱健康检查。未更改或停止该服务。`);
  const previous = readJSON(identityFile);
  if (matchesOwnProcess(previous)) throw new Error(`本应用进程仍在运行，但健康检查失败。请先查看 ${resolve(local, 'server.log')}。`);
  if (!existsSync(entry)) throw new Error('尚未找到构建结果，请在项目目录运行 npm run build 后重试。');
  const log = openSync(resolve(local, 'server.log'), 'a', 0o600);
  const launchId=randomUUID();
  const environment = { ...channelEnv, MAC_BUTLER_LAUNCH_ID:launchId, MAC_BUTLER_ROOT: root, MAC_BUTLER_PORT: String(port), MAC_BUTLER_DATA_DIR: local };
  delete environment.NODE_OPTIONS; delete environment.NODE_PATH;
  let child;
  try {
    child = await startIndependent('host', process.execPath, [entry], {cwd: root, stdio: ['ignore', log, log], env: environment, windowsHide:true, pidFile});
  } finally { closeSync(log); }
  const identity = { ...processInfo(child.pid), root, entry, node: process.execPath, port, launchId, buildId: release?.buildId??null };
  if (!identity.started || !matchesOwnProcess(identity)) throw new Error(`无法验证启动进程，请查看 ${resolve(local, 'server.log')}。`);
  writeFileSync(identityFile, JSON.stringify(identity, null, 2), { mode: 0o600 });
  writeFileSync(pidFile, String(child.pid), { mode: 0o600 });
  // Windows performs native DACL and runtime checks before opening its port.
  // A cold start can exceed the old 15-second polling budget while remaining
  // healthy. Stay within the desktop's 120-second launcher deadline and keep
  // verifying the same launch identity instead of starting another process.
  // Retry a transient reset only here, after this launch's process was checked;
  // the preflight above still refuses an unknown or unresponsive listener.
  const deadline=Date.now()+(process.platform==='win32'?90000:15000);
  while(Date.now()<deadline) {
    const current=await health(launchId);
    if (current === 'ready') { console.log(`云舱已启动：${url}`); return; }
    if (current === 'occupied') throw Error(`端口 ${port} 的响应不属于刚启动的后台，未连接或停止其他服务。`);
    if (!alive(child.pid)) break;
    await delay(200);
  }
  throw new Error(`本地服务未能启动。请查看 ${resolve(local, 'server.log')}；未停止任何其他服务。`);
}
async function stop() {
  if (!existsSync(pidFile)) { console.log('云舱没有记录中的运行进程。'); return; }
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  const record = readJSON(identityFile);
  if (!record || record.pid !== pid || !matchesOwnProcess(record)) {
    if (record?.pid === pid && !alive(pid)) {
      rmSync(pidFile, { force: true }); rmSync(identityFile, { force: true });
      console.log('云舱进程已退出，已清理过期记录。'); return;
    }
    throw new Error('进程身份与本启动器的记录不符，未发送停止信号。手动启动的服务请从原终端停止。');
  }
  if(process.platform==='win32'){
    const response=await fetch(`${url}/api/host/shutdown`,{method:'POST',headers:{'X-Butler-Launch-Id':record.launchId},signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error('无法验证后台停止请求，未终止进程。');
  }else process.kill(pid, 'SIGTERM');
  // Allow the host to drain its sessions within the desktop updater's 30-second command budget.
  const deadline = Date.now() + 26000;
  while (Date.now() < deadline) {
    if (!alive(pid)) {
      if (existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8').trim()) === pid) rmSync(pidFile);
      rmSync(identityFile, { force: true }); console.log('云舱本地服务已停止。'); return;
    }
    await delay(200);
  }
  throw new Error('已请求正常停止，进程仍在结束任务。未强制终止，请稍后重试。');
}

let lock;
async function run() {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('MAC_BUTLER_PORT 必须是 1024–65535 的端口。');
  if (!['start', 'stop', 'ensure'].includes(process.argv[2])) throw new Error('用法：node scripts/lifecycle.mjs start|stop|ensure');
  const action=process.argv[2];
  const maintenance=resolve(local+' Updates','active.json');
  // A health poll must not even open SQLite while the data tree is being copied.
  if(action==='ensure'&&existsSync(maintenance))return;
  secureDirectory(local);
  lock = acquireLock();
  if(action==='ensure'&&existsSync(maintenance))return;
  // The same lock orders explicit stops against unattended recovery.
  if(action==='stop'){
    writeFileSync(pausedFile,'Paused by an explicit stop. Open the app to resume.\n',{mode:0o600});
    await stop();
  }else if(action==='ensure'&&existsSync(pausedFile)){
    console.log('云舱后台已暂停；重新打开应用后恢复。');
  }else{
    if(action==='start')rmSync(pausedFile,{force:true});
    await start();
  }
}
try { await run(); }
catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
finally { lock?.close(); }
