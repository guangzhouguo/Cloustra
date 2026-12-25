import hashlib, importlib.util, json, os, signal, subprocess, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('recovery', Path(__file__).parents[1] / 'scripts/computer-tunnel-recovery.py')
recovery = importlib.util.module_from_spec(spec); spec.loader.exec_module(recovery)


class RecoveryChecks(unittest.TestCase):
    def test_private_configuration_rejects_links_and_public_permissions(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory) / 'config.json'; p.write_text('{}'); p.chmod(0o600)
            self.assertEqual(recovery.private_json(p), {})
            link = p.with_name('link'); link.symlink_to(p)
            with self.assertRaises(OSError): recovery.private_json(link)
            link.unlink(); os.link(p, link)
            with self.assertRaises(ValueError): recovery.private_json(p)
            link.unlink(); p.chmod(0o644)
            with self.assertRaises(ValueError): recovery.private_json(p)

    def test_state_replace_never_follows_an_existing_symlink(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / 'unrelated'; target.write_text('preserve')
            state = Path(directory) / 'state.json'; state.symlink_to(target)
            recovery.atomic_json(state, {'phase':'online'})
            self.assertEqual(target.read_text(), 'preserve')
            self.assertFalse(state.is_symlink())
            self.assertEqual(state.stat().st_mode & 0o777, 0o600)

    def arguments(self):
        return recovery.ssh_arguments(Path('/fixture/with spaces/development'),
            dict(host='example.com',port=22,user='butler-computers',keyPath='/fixture/key',remotePort=14330),60303,4318)

    def carrier(self):
        return dict(pid=1234,start='100',uid=os.getuid(),parent=111,state='S',cwd=Path('/fixture'),
                    exe=Path('/usr/bin/ssh').resolve(),args=[os.fsencode(v) for v in self.arguments()])

    def test_main_backend_carrier_and_wrong_routes_are_never_adopted(self):
        p = self.carrier(); root = Path('/fixture'); owner = dict(pid=5678); expected = self.arguments()
        self.assertTrue(recovery.owned_ssh(p,root,owner,expected))
        for changed in [dict(parent=5678),dict(uid=os.getuid()+1),dict(exe=Path('/usr/bin/other')),dict(cwd=Path('/other'))]:
            self.assertFalse(recovery.owned_ssh({**p,**changed},root,owner,expected))
        for bad,good in [('StrictHostKeyChecking=no','StrictHostKeyChecking=yes'),('ProxyCommand=other',next(v for v in expected if v.startswith('ProxyCommand=')))]:
            args=[os.fsencode(bad if v==good else v) for v in expected]
            self.assertFalse(recovery.owned_ssh({**p,'args':args},root,owner,expected))

    def test_original_ssh_key_pin_and_forwarding_are_preserved(self):
        args = self.arguments()
        self.assertIn('StrictHostKeyChecking=yes',args)
        self.assertIn('GlobalKnownHostsFile=/dev/null',args)
        self.assertIn('UserKnownHostsFile="/fixture/with spaces/development/computer-known-hosts"',args)
        self.assertEqual(args[args.index('-i')+1],'/fixture/key')
        self.assertEqual(args[args.index('-R')+1],'127.0.0.1:14330:127.0.0.1:4318')
        self.assertIn('ExitOnForwardFailure=yes',args)

    def test_proxy_adoption_requires_our_private_configuration_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); p=root/'.local/uplink/config.yaml';p.parent.mkdir(parents=True)
            p.write_text('fixture');p.chmod(0o600)
            digest=hashlib.sha256(p.read_bytes()).hexdigest();binary=Path(sys.executable)
            proc=dict(uid=os.getuid(),cwd=root,state='S',exe=binary.resolve(),args=[b'proxy',b'-f',os.fsencode(p)])
            self.assertTrue(recovery.owned_proxy(proc,root,binary,digest))
            self.assertFalse(recovery.owned_proxy(proc,root,binary,'0'*64))
            outside=root/'other-client/config.yaml';outside.parent.mkdir();outside.write_text('fixture');outside.chmod(0o600)
            self.assertFalse(recovery.owned_proxy({**proc,'args':[b'proxy',b'-f',os.fsencode(outside)]},root,binary,digest))

    def test_pidfd_rejects_reused_process_identity_without_signalling(self):
        child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(10)'])
        try:
            ref=recovery.process(child.pid);ref['start']=str(int(ref['start'])+1)
            with self.assertRaises(ValueError):recovery.Handle(ref,lambda _:True)
            self.assertIsNone(child.poll())
        finally:child.terminate();child.wait(timeout=3)

    def test_owned_helper_is_terminated_through_its_pinned_pidfd(self):
        child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(10)'])
        handle=None
        try:
            handle=recovery.Handle(recovery.process(child.pid),lambda p:p['uid']==os.getuid())
            self.assertTrue(handle.alive());handle.terminate();child.wait(timeout=3);self.assertFalse(handle.alive())
        finally:
            if handle:handle.close()
            if child.poll() is None:child.terminate();child.wait(timeout=3)

    def test_retries_back_off_and_do_not_duplicate_a_healthy_carrier(self):
        self.assertEqual([recovery.retry_seconds(n) for n in range(8)],[5,10,20,40,60,60,60,60])
        self.assertTrue(recovery.needs_fallback(False,True,False,20,20))
        for args in [(True,True,False,20,20),(None,True,False,20,20),(False,False,False,20,20),(False,True,True,20,20),(False,True,False,19,20)]:
            self.assertFalse(recovery.needs_fallback(*args))

    def test_reachability_sends_no_credentials_and_uses_proxy_after_direct_failure(self):
        class Response:
            status=401
            def read(self,_):return b'{"code":"PAIRING_REQUIRED"}'
            def __enter__(self):return self
            def __exit__(self,*_):pass
        class Opener:
            def __init__(self,fail):self.fail=fail
            def open(self,url,**kwargs):
                self_url.append(url)
                if self.fail:raise OSError('fixture route down')
                return Response()
        self_url=[]
        with patch.object(recovery.urllib.request,'build_opener',side_effect=[Opener(True),Opener(False)]) as build:
            self.assertTrue(recovery.reachable('https://example.com/api/health',60303))
            self.assertEqual(build.call_count,2)
        self.assertEqual(self_url,['https://example.com/api/health']*2)

    def test_worker_rebuilds_failed_fallback_without_replacing_proxy_or_business_backend(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);data=root/'.local/development';uplink=data/'computer-tunnel-uplink'
            uplink.mkdir(parents=True,mode=0o700)
            key=data/'computer-key-11111111-1111-4111-8111-111111111111'
            config=dict(host='example.com',port=22,user='butler-computers',keyPath=str(key),remotePort=14330,hostPublicKey='ssh-ed25519 fixture')
            grant=dict(id='11111111-1111-4111-8111-111111111111',origin='https://example.com',basePath='/computers/11111111-1111-4111-8111-111111111111',keyPath=str(key),ssh={k:v for k,v in config.items() if k!='keyPath'})
            def write(path,value):path.write_text(value);path.chmod(0o600)
            write(key,'synthetic-key-reference')
            write(data/'computer-tunnel.json',json.dumps(config));write(data/'computer-enrollment.json',json.dumps(grant))
            write(data/'public-entry.json',json.dumps(dict(origin=grant['origin'],basePath=grant['basePath'],port=4318)))
            write(data/'computer-known-hosts','example.com ssh-ed25519 fixture\n');write(uplink/'config.yaml','synthetic-proxy-configuration')
            digest=hashlib.sha256((uplink/'config.yaml').read_bytes()).hexdigest()
            owner=dict(pid=5678);clock=[100];running={101:True,102:True};spawned=[];terminated=[]
            expected=recovery.ssh_arguments(data,config,60303,4318)
            records={101:dict(pid=101,start='1',uid=os.getuid(),parent=1,state='S',cwd=root,exe=Path('/usr/bin/verge-mihomo').resolve(),args=[b'proxy',b'-f',os.fsencode(uplink/'config.yaml')]),
                     102:dict(pid=102,start='2',uid=os.getuid(),parent=1,state='S',cwd=root,exe=Path('/usr/bin/ssh').resolve(),args=[os.fsencode(v) for v in expected])}
            meta=dict(binary='/usr/bin/verge-mihomo',directory=str(uplink),port=60303,configurationSha256=digest,adopt=dict(proxy=dict(pid=101,start='1'),ssh=dict(pid=102,start='2')))
            class FakeHandle:
                def __init__(self,ref,validate):
                    self.ref={k:ref[k] for k in ['pid','start']}
                    if not validate(records[ref['pid']]):raise ValueError('fixture ownership rejected')
                def alive(self):return running[self.ref['pid']]
                def close(self):pass
                def terminate(self):terminated.append(self.ref['pid'])
            class FakeChild:
                pid=201
                def poll(self):return None
            def spawn(args,**kwargs):
                spawned.append(args);running[201]=True
                records[201]=dict(pid=201,start='3',uid=os.getuid(),parent=111,state='S',cwd=root,exe=Path('/usr/bin/ssh').resolve(),args=[os.fsencode(v) for v in args])
                return FakeChild()
            def wait(seconds):
                clock[0]+=seconds
                if clock[0]>=110:running[102]=False
                if clock[0]>=135:recovery.STOP=True;recovery.HANDOFF=True
            def online(*_):return clock[0]<110 or 201 in running
            original_is_file=Path.is_file
            recovery.STOP=False;recovery.HANDOFF=False
            try:
                with patch.object(recovery,'backend',return_value=owner),patch.object(recovery,'process',side_effect=lambda pid:records[pid]),patch.object(recovery,'Handle',FakeHandle),patch.object(recovery,'reachable',side_effect=online),patch.object(recovery.subprocess,'Popen',side_effect=spawn),patch.object(recovery.signal,'signal'),patch.object(recovery.time,'monotonic',side_effect=lambda:clock[0]),patch.object(recovery.time,'sleep',side_effect=wait),patch.object(Path,'is_file',lambda p:True if str(p)=='/usr/bin/verge-mihomo' else original_is_file(p)):
                    recovery.worker(root,data,meta)
                self.assertEqual(len(spawned),1);self.assertEqual(spawned[0][0],'/usr/bin/ssh')
                self.assertEqual(terminated,[])
                state=recovery.private_json(data/'computer-tunnel-recovery.json')
                self.assertEqual(state['proxy']['pid'],101);self.assertEqual(state['ssh']['pid'],201);self.assertEqual(state['backendPid'],5678)
            finally:recovery.STOP=False;recovery.HANDOFF=False


if __name__ == '__main__': unittest.main()
