"""Supervise this Linux development instance's optional private TCP uplink."""
from pathlib import Path
import fcntl, hashlib, json, os, re, select, signal, stat, subprocess, sys, time, uuid
import urllib.request, urllib.error, urllib.parse

STOP = False
HANDOFF = False


def private_bytes(path, limit=16384):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        s = os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or s.st_nlink != 1 or s.st_mode & 0o077 or s.st_size > limit:
            raise ValueError('Unsafe private configuration')
        with os.fdopen(fd, 'rb', closefd=False) as source:
            return source.read(limit + 1)
    finally:
        os.close(fd)


def private_json(path):
    return json.loads(private_bytes(path))


def atomic_json(path, value):
    temporary = path.with_name(path.name + '.' + str(uuid.uuid4()) + '.tmp')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, 'w') as destination:
            destination.write(json.dumps(value) + '\n')
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def process(pid):
    p = Path('/proc') / str(pid)
    fields = (p / 'stat').read_text().split(') ', 1)[1].split()
    return dict(pid=int(pid), start=fields[19], parent=int(fields[1]), state=fields[0],
                uid=p.stat().st_uid, cwd=(p / 'cwd').resolve(), exe=(p / 'exe').resolve(),
                args=[v for v in (p / 'cmdline').read_bytes().split(b'\0') if v])


def backend(root, data):
    record = private_json(data / 'server-process.json')
    p = process(record['pid'])
    entry = root / 'dist/server/server/index.js'
    if (p['state'] == 'Z' or p['uid'] != os.getuid() or p['cwd'] != root
            or p['exe'] != Path(record['node']).resolve() or record['root'] != str(root)
            or record['entry'] != str(entry)
            or p['args'][:2] != [os.fsencode(record['node']), os.fsencode(entry)]):
        raise ValueError('Backend ownership mismatch')
    return p


def option(args, name):
    index = args.index(os.fsencode(name))
    return os.fsdecode(args[index + 1])


def ssh_arguments(data, config, port, public_port):
    known = str(data / 'computer-known-hosts').replace('\\', '\\\\').replace('"', '\\"')
    return ['/usr/bin/ssh', '-F', '/dev/null', '-N', '-T', '-p', str(config['port']), '-i', config['keyPath'],
            '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes',
            '-o', f'UserKnownHostsFile="{known}"', '-o', 'GlobalKnownHostsFile=/dev/null',
            '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
            '-o', 'ConnectTimeout=15', '-o', 'LogLevel=ERROR',
            '-o', f'ProxyCommand=/usr/bin/nc -X 5 -x 127.0.0.1:{port} %h %p',
            '-R', f"127.0.0.1:{config['remotePort']}:127.0.0.1:{public_port}",
            config['user'] + '@' + config['host']]


def owned_ssh(p, root, owner, expected):
    # Never adopt or stop the business backend's original SSH child.
    if p['uid'] != os.getuid() or p['cwd'] != root or p['state'] == 'Z' or p['parent'] == owner['pid'] or p['exe'] != Path('/usr/bin/ssh').resolve():
        return False
    try:
        required = ['BatchMode=yes', 'IdentitiesOnly=yes', 'StrictHostKeyChecking=yes',
                    'GlobalKnownHostsFile=/dev/null', 'ExitOnForwardFailure=yes']
        required += [v for v in expected if v.startswith(('UserKnownHostsFile=', 'ProxyCommand='))]
        return (all(os.fsencode(v) in p['args'] for v in required)
                and all(option(p['args'], v) == expected[expected.index(v) + 1] for v in ['-F', '-p', '-i', '-R'])
                and os.fsdecode(p['args'][-1]) == expected[-1])
    except (ValueError, IndexError):
        return False


def owned_proxy(p, root, binary, digest):
    if p['uid'] != os.getuid() or p['cwd'] != root or p['state'] == 'Z' or p['exe'] != binary.resolve():
        return False
    try:
        config = Path(option(p['args'], '-f'))
        return (config.resolve().is_relative_to((root / '.local').resolve()) and config.name == 'config.yaml'
                and hashlib.sha256(private_bytes(config, 262144)).hexdigest() == digest)
    except (OSError, ValueError, IndexError):
        return False


class Handle:
    def __init__(self, ref, validate):
        self.ref = dict(pid=int(ref['pid']), start=str(ref['start']))
        self.fd = os.pidfd_open(self.ref['pid'])
        try:
            p = process(self.ref['pid'])
            if p['start'] != self.ref['start'] or not validate(p):
                raise ValueError('Helper ownership mismatch')
        except Exception:
            os.close(self.fd)
            raise

    def alive(self):
        return not select.select([self.fd], [], [], 0)[0]

    def terminate(self):
        if self.alive():
            try:
                signal.pidfd_send_signal(self.fd, signal.SIGTERM)
            except ProcessLookupError:
                pass

    def close(self):
        os.close(self.fd)


def retry_seconds(attempt):
    return min(60, 5 * 2 ** min(max(0, attempt), 4))


def needs_fallback(online, proxy_alive, ssh_alive, now, due):
    return online is False and proxy_alive and not ssh_alive and now >= due


def reachable(url, proxy_port=None):
    routes = [{}] + ([{'https': f'http://127.0.0.1:{proxy_port}'}] if proxy_port else [])
    for route in routes:
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler(route))
            try:
                response = opener.open(url, timeout=3)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                value = json.loads(response.read(8192))
                if value.get('app') == 'mac-butler' or value.get('code') == 'PAIRING_REQUIRED':
                    return True
                if response.status == 503 and value.get('code') == 'MAC_OFFLINE':
                    return False
        except (OSError, ValueError):
            pass
    return None


def open_private_log(path):
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    s = os.fstat(fd)
    if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or s.st_nlink != 1 or s.st_mode & 0o077:
        os.close(fd)
        raise ValueError('Unsafe recovery log')
    if s.st_size > 1048576:
        os.ftruncate(fd, 0)
    return fd


def worker(root, data, meta):
    global STOP, HANDOFF
    def stop(*_):
        global STOP
        STOP = True
    def handoff(*_):
        global STOP, HANDOFF
        STOP = True; HANDOFF = True
    signal.signal(signal.SIGTERM, stop); signal.signal(signal.SIGINT, stop); signal.signal(signal.SIGUSR1, handoff)
    owner = backend(root, data)
    config = private_json(data / 'computer-tunnel.json')
    grant = private_json(data / 'computer-enrollment.json')
    listener = private_json(data / 'public-entry.json')
    if grant['ssh'] != {k:v for k,v in config.items() if k != 'keyPath'} or grant['origin'] != listener['origin'] or grant['basePath'] != listener['basePath']:
        raise ValueError('Enrollment identity mismatch')
    origin = urllib.parse.urlsplit(grant['origin'])
    if origin.scheme != 'https' or origin.username or origin.password or origin.query or origin.fragment or grant['basePath'] != '/computers/' + grant['id']:
        raise ValueError('Invalid enrolled address')
    if (config['host'] != origin.hostname or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]{0,252}', config['host'])
            or config['user'] != 'butler-computers' or type(config['port']) is not int or not 1 <= config['port'] <= 65535
            or type(config['remotePort']) is not int or not 14330 <= config['remotePort'] <= 14429):
        raise ValueError('Unexpected enrolled SSH endpoint')
    key = Path(config['keyPath'])
    ks = key.lstat()
    if (config['keyPath'] != grant['keyPath'] or key.parent != data or not re.fullmatch(r'computer-key-[a-f0-9-]{36}', key.name, re.I)
            or not stat.S_ISREG(ks.st_mode) or ks.st_uid != os.getuid() or ks.st_nlink != 1 or ks.st_mode & 0o077):
        raise ValueError('Unsafe enrollment key reference')
    host = config['host'] if config['port'] == 22 else f"[{config['host']}]:{config['port']}"
    if private_bytes(data / 'computer-known-hosts') != (host + ' ' + config['hostPublicKey'] + '\n').encode():
        raise ValueError('Original SSH host pin changed')
    directory = data / 'computer-tunnel-uplink'
    if Path(meta['directory']) != directory or directory.is_symlink():
        raise ValueError('Unexpected uplink directory')
    ds = directory.stat()
    if ds.st_uid != os.getuid() or ds.st_mode & 0o077 or not stat.S_ISDIR(ds.st_mode):
        raise ValueError('Unsafe uplink directory')
    binary = Path(meta['binary'])
    if binary != Path('/usr/bin/verge-mihomo') or not binary.is_file():
        raise ValueError('Existing network client unavailable')
    port = meta['port']
    if type(port) is not int or not 1024 <= port <= 65535:
        raise ValueError('Invalid private listener')
    configuration = directory / 'config.yaml'
    digest = meta['configurationSha256']
    if hashlib.sha256(private_bytes(configuration, 262144)).hexdigest() != digest:
        raise ValueError('Uplink configuration changed')
    expected = ssh_arguments(data, config, port, listener['port'])
    validators = dict(proxy=lambda p:owned_proxy(p, root, binary, digest), ssh=lambda p:owned_ssh(p, root, owner, expected))
    state_path = data / 'computer-tunnel-recovery.json'
    try:
        prior = private_json(state_path)
    except (OSError, ValueError):
        prior = {}
    handles, children = {}, []
    for kind in ['proxy', 'ssh']:
        for ref in [prior.get(kind), meta.get('adopt', {}).get(kind)]:
            if not ref:
                continue
            try:
                handles[kind] = Handle(ref, validators[kind]); break
            except (OSError, ValueError, KeyError):
                pass
    url = grant['origin'] + grant['basePath'] + '/api/health'
    environment = {k:v for k,v in os.environ.items() if k in ['HOME','PATH','LANG','LC_ALL','TZ','TMPDIR']}
    online, checked, healthy_since = None, 0, None
    last_backend = time.monotonic()
    attempts = dict(proxy=0, ssh=0); next_retry = dict(proxy=0, ssh=0)
    cleanup = False

    def save(phase):
        atomic_json(state_path, dict(phase=phase, mode='private-tcp-uplink', pid=os.getpid(), backendPid=owner['pid'],
                    proxy=handles['proxy'].ref if 'proxy' in handles else None, ssh=handles['ssh'].ref if 'ssh' in handles else None,
                    updatedAt=time.strftime('%Y-%m-%dT%H:%M:%S%z')))

    def start(kind):
        next_retry[kind] = time.monotonic() + retry_seconds(attempts[kind]); attempts[kind] += 1
        if kind == 'proxy' and hashlib.sha256(private_bytes(configuration, 262144)).hexdigest() != digest:
            raise ValueError('Uplink configuration changed')
        args = [str(binary), '-d', str(directory), '-f', str(configuration)] if kind == 'proxy' else expected
        fd = open_private_log(directory / (kind + '.log'))
        try:
            child = subprocess.Popen(args, cwd=root, env=environment, stdin=subprocess.DEVNULL,
                                     stdout=fd, stderr=fd, close_fds=True, start_new_session=True)
        finally:
            os.close(fd)
        children.append(child)
        p = process(child.pid)
        handles[kind] = Handle(p, validators[kind])

    save('monitoring')
    try:
        while not STOP:
            now = time.monotonic()
            try:
                owner = backend(root, data); last_backend = now
            except (OSError, ValueError, KeyError):
                if now - last_backend > 30:
                    cleanup = True; break
                time.sleep(1); continue
            if private_json(data / 'computer-tunnel.json') != config or private_json(data / 'computer-enrollment.json') != grant:
                cleanup = True; break
            for kind in list(handles):
                if not handles[kind].alive():
                    handles.pop(kind).close()
            for child in children[:]:
                if child.poll() is not None:
                    children.remove(child)
            if 'proxy' not in handles and now >= next_retry['proxy']:
                try:
                    start('proxy')
                except (OSError, ValueError):
                    save('retrying')
            if now - checked >= 15:
                online = reachable(url, port); checked = now
                if online is True:
                    healthy_since = healthy_since or now
                    if now - healthy_since >= 60:
                        attempts = dict(proxy=0, ssh=0)
                else:
                    healthy_since = None
            if STOP:
                break
            if needs_fallback(online, 'proxy' in handles, 'ssh' in handles, now, next_retry['ssh']):
                try:
                    start('ssh')
                except (OSError, ValueError):
                    save('retrying')
            save('online' if online is True else 'connecting' if online is False else 'network-unconfirmed')
            for _ in range(3):
                if STOP:
                    break
                time.sleep(1)
        cleanup = cleanup or (STOP and not HANDOFF)
    finally:
        # Preserve live helpers on monitor errors or explicit handoff. The next
        # monitor adopts pinned identities, without interrupting the carrier.
        save('stopped' if cleanup else 'handoff')
        for kind in ['ssh', 'proxy']:
            if kind in handles:
                if cleanup:
                    handles[kind].terminate()
                handles[kind].close()


def main():
    os.umask(0o077)
    root = Path(sys.argv[1]).resolve(strict=True)
    data = root / '.local/development'
    ds = data.lstat()
    if not stat.S_ISDIR(ds.st_mode) or ds.st_uid != os.getuid() or ds.st_mode & 0o077:
        raise ValueError('Unsafe development directory')
    meta_path = data / 'computer-tunnel-uplink.json'
    if not meta_path.exists():
        return
    meta = private_json(meta_path)
    if meta.get('version') != 1 or meta.get('enabled') is not True:
        return
    if '--launch' in sys.argv:
        backend(root, data)
        fd = os.open(data / 'computer-tunnel-recovery.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            s = os.fstat(fd)
            if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or s.st_nlink != 1 or s.st_mode & 0o077:
                raise ValueError('Unsafe recovery lock')
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            log = open_private_log(data / 'computer-tunnel-recovery.log')
            try:
                subprocess.Popen([sys.executable, __file__, str(root), '--worker', str(fd)], cwd=root,
                                 stdin=subprocess.DEVNULL, stdout=log, stderr=log, pass_fds=(fd,), start_new_session=True)
            finally:
                os.close(log)
        finally:
            os.close(fd)
    elif '--worker' in sys.argv:
        fd = int(sys.argv[-1]); actual = os.fstat(fd); expected = (data / 'computer-tunnel-recovery.lock').lstat()
        if (actual.st_dev, actual.st_ino) != (expected.st_dev, expected.st_ino):
            raise ValueError('Recovery lock mismatch')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        worker(root, data, meta)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Tunnel recovery monitor stopped:', type(error).__name__, flush=True)
        sys.exit(1)
