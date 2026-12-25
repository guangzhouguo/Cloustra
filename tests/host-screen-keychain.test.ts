import {it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
// This uses a disposable Keychain, never the user's login Keychain or password.
it.skipIf(process.platform!=='darwin')('stores, updates and forgets credentials in a real isolated keychain, failing closed when it is locked',()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-screen-keychain-')),fixture=join(dir,'main.swift'),exe=join(dir,'fixture');
 try{
  writeFileSync(fixture,`import Foundation
import Security
SecKeychainSetUserInteractionAllowed(false)
func phase(_ s: String) { FileHandle.standardError.write(Data((s + "\\n").utf8)) }
let path = CommandLine.arguments[1]
let key = "disposable-keychain-fixture"
var chain: SecKeychain?
guard key.withCString({ SecKeychainCreate(path, UInt32(key.utf8.count), $0, false, nil, &chain) }) == errSecSuccess, let chain = chain else { exit(10) }
phase("created")
defer { SecKeychainDelete(chain) }
do {
 let store = HostScreenCredentialStore(keychain: chain, account: "fixture")
 guard !store.configured() else { exit(11) }
 phase("empty")
 try store.save("synthetic-first")
 phase("saved")
 guard store.configured(), try store.load() == "synthetic-first" else { exit(12) }
 try store.save("synthetic-second")
 phase("updated")
 guard try store.load() == "synthetic-second" else { exit(13) }
 guard SecKeychainLock(chain) == errSecSuccess else { exit(14) }
 phase("locked")
 var refused = false
 do { _ = try store.load() } catch { refused = true }
 guard refused else { exit(15) }
 guard key.withCString({ SecKeychainUnlock(chain, UInt32(key.utf8.count), $0, true) }) == errSecSuccess else { exit(16) }
 try store.forget()
 phase("forgotten")
 guard !store.configured() else { exit(17) }
 var missing = false
 do { _ = try store.load() } catch { missing = true }
 guard missing else { exit(18) }
 print("keychain lifecycle passed")
} catch { exit(19) }
`);
  const build=spawnSync('/usr/bin/xcrun',['swiftc',fixture,resolve('native/host-screen/CredentialStore.swift'),'-o',exe],{encoding:'utf8',timeout:40000});expect(build.status,build.stderr).toBe(0);
  const run=spawnSync(exe,[join(dir,'fixture.keychain')],{encoding:'utf8',timeout:15000});expect(run.status,run.stderr).toBe(0);expect(run.stdout.trim()).toBe('keychain lifecycle passed');
 }finally{rmSync(dir,{recursive:true,force:true});}
},60000);
