import {spawn, spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {readlink} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const runner = '/usr/bin/systemd-run';

function serviceOwnsPidFile(path) {
  // An existing forking host service must keep its recorded main PID.
  const unit = readFileSync('/proc/self/cgroup', 'utf8').match(/\/([^/\n]+\.service)$/m)?.[1];
  if (!unit) return false;
  const result = spawnSync('/usr/bin/systemctl', ['--user', 'show', '--property=PIDFile', '--value', '--', unit], {encoding: 'utf8', timeout: 3000});
  return result.status === 0 && result.stdout.trim() === path;
}

export function independentCommand(role, file, args, env = process.env, pidFile) {
  if (process.platform === 'linux') {
    const runtime = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
    if (existsSync(join(runtime, 'systemd/private')) && !(pidFile && serviceOwnsPidFile(pidFile))) {
      // A scope inherits the caller's environment and file descriptors, and
      // keeps the whole process tree alive after the launching service exits.
      const unit = `cloustra-${role}-${randomUUID()}.scope`;
      return [runner, '--user', '--scope', '--quiet', '--collect', '--unit=' + unit, '--', file, ...args];
    }
  }
  return [file, ...args];
}

export async function startIndependent(role, file, args, options) {
  const {pidFile, ...spawnOptions} = options;
  const [command, ...argv] = independentCommand(role, file, args, options.env, pidFile);
  const child = spawn(command, argv, {...spawnOptions, detached: true});
  await once(child, 'spawn');
  if (command === runner) {
    // systemd-run --scope execs the target in place. The initial spawn event
    // acknowledges only the wrapper; the installer may exit as soon as we return.
    const wrapper = realpathSync(runner);
    const deadline = performance.now() + 10000;
    while (child.exitCode === null && child.signalCode === null) {
      try {
        if (await readlink(`/proc/${child.pid}/exe`) !== wrapper) break;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (performance.now() >= deadline) {
        child.kill();
        throw Error('Timed out starting ' + role + ' in its own systemd scope');
      }
      await delay(10);
    }
    if (child.signalCode || child.exitCode) throw Error(`Failed to launch ${role}: ${child.signalCode || child.exitCode}`);
  }
  child.unref();
  return child;
}
