import {it,expect} from 'vitest';import {spawnSync} from 'node:child_process';import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
it.skipIf(process.platform!=='darwin')('uses lock evidence from IOConsoleUsers and fails closed for stale, foreign or unreadable sessions',()=>{
 const root=mkdtempSync(join(tmpdir(),'butler-screen-state-'));
 try{
  writeFileSync(join(root,'main.swift'),`import Foundation
let session:[String:Any] = ["kCGSSessionUserIDKey":501,"kCGSSessionOnConsoleKey":true,"kCGSessionLoginDoneKey":true]
let locked=session.merging(["CGSSessionScreenIsLocked":true]){_,new in new}
let results = [
 hostScreenState(session:session,consoleUsers:[locked],uid:501,frontmost:nil),
 hostScreenState(session:locked,consoleUsers:[locked],uid:501,frontmost:nil),
 hostScreenState(session:nil,consoleUsers:[locked],uid:501,frontmost:nil),
 hostScreenState(session:session,consoleUsers:[locked],uid:502,frontmost:nil),
 hostScreenState(session:session,consoleUsers:[session],uid:501,frontmost:nil),
 hostScreenState(session:session,consoleUsers:nil,uid:501,frontmost:nil),
 hostScreenState(session:session,consoleUsers:[session],uid:501,frontmost:"com.apple.loginwindow")]
print(String(data:try! JSONEncoder().encode(results),encoding:.utf8)!)`);
  const built=spawnSync('/usr/bin/xcrun',['swiftc',resolve('native/host-screen/SessionState.swift'),join(root,'main.swift'),'-o',join(root,'probe')],{encoding:'utf8',timeout:60000});expect(built.status,built.stderr).toBe(0);
  const result=spawnSync(join(root,'probe'),[],{encoding:'utf8',timeout:10000});expect(result.status).toBe(0);expect(JSON.parse(result.stdout)).toEqual(['locked','locked','unknown','no-user','unlocked','unknown','unknown']);
 }finally{rmSync(root,{recursive:true,force:true});}
},70000);

it.skipIf(process.platform!=='darwin')('accepts only a consistent focused secure system-login target, including system-wide focus when app focus is unavailable',()=>{
 const root=mkdtempSync(join(tmpdir(),'butler-screen-focus-'));
 try{
  writeFileSync(join(root,'main.swift'),`import Foundation
func selected(_ application:Int?,_ system:Int?)->Int? { hostScreenFocusedTarget(application:application,system:system,isSecure:{$0 == 1 || $0 == 2},same:{$0 == $1}) }
let result = [selected(1,1), selected(nil,1), selected(1,nil), selected(3,1), selected(1,2), selected(nil,3), selected(nil,nil)]
print(String(data:try! JSONEncoder().encode(result),encoding:.utf8)!)`);
  const built=spawnSync('/usr/bin/xcrun',['swiftc',resolve('native/host-screen/SessionState.swift'),join(root,'main.swift'),'-o',join(root,'probe')],{encoding:'utf8',timeout:60000});expect(built.status,built.stderr).toBe(0);
  const result=spawnSync(join(root,'probe'),[],{encoding:'utf8',timeout:10000});expect(result.status).toBe(0);expect(JSON.parse(result.stdout)).toEqual([1,1,1,null,null,null,null]);
 }finally{rmSync(root,{recursive:true,force:true});}
},70000);
