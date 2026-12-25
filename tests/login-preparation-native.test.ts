import {it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

it.skipIf(process.platform!=='darwin')('creates a real Shift transition and limits focus recovery to one verified visible secure field',()=>{
 const directory=mkdtempSync(join(tmpdir(),'butler-login-policy-'));
 try{
  writeFileSync(join(directory,'main.swift'),`import Foundation
import CoreGraphics
let source = CGEventSource(stateID: .hidSystemState)!
let shift = loginWakeEvents(source: source)!
let tab = loginTabEvents(source: source)!
func candidate(_ id:Int,_ pid:Int32=170,_ enabled:Bool=true,_ visible:Bool=true,_ secure:Bool=true)->LoginCandidate { LoginCandidate(index:id,pid:pid,secure:secure,enabled:enabled,visible:visible) }
func selection(_ result:LoginCandidateSelection<Int>)->String {
 switch result { case .none:return "none";case .selected(let id):return "field-\\(id)";case .unsafe:return "unsafe" }
}
let selected = [
 selectLoginCandidate([], expectedPID:170, complete:true),
 selectLoginCandidate([candidate(1)], expectedPID:170, complete:true),
 selectLoginCandidate([candidate(1),candidate(2)], expectedPID:170, complete:true),
 selectLoginCandidate([candidate(1,999)], expectedPID:170, complete:true),
 selectLoginCandidate([candidate(1,170,false)], expectedPID:170, complete:true),
 selectLoginCandidate([candidate(1,170,true,false)], expectedPID:170, complete:true),
 selectLoginCandidate([candidate(1,170,true,true,false)], expectedPID:170, complete:true),
 selectLoginCandidate([candidate(1)], expectedPID:170, complete:false)]
func recover(_ app:Int?,_ system:Int?)->Bool { loginPreparationFocusAllowsRecovery(application:app,system:system,belongsToLogin:{$0 < 4},isSecure:{$0 == 1 || $0 == 2},same:{$0 == $1}) }
func reads(_ app:LoginFocusRead<Int>,_ system:LoginFocusRead<Int>)->Bool { loginPreparationFocusReadsAllowRecovery(application:app,system:system,belongsToLogin:{$0 < 4},isSecure:{$0 == 1 || $0 == 2},same:{$0 == $1}) }
let report:[String:Any] = [
 "reads":[reads(.known(nil),.known(nil)),reads(.known(1),.known(1)),reads(.failed,.known(nil)),reads(.known(nil),.failed),reads(.failed,.failed)],
 "tabAllowed":selected.map { loginPreparationMayTab(selection:$0,attempt:2) },
 "tabBounded":(0..<6).map { loginPreparationMayTab(selection:LoginCandidateSelection<Int>.none,attempt:$0) },
 "recover":[recover(nil,nil),recover(3,1),recover(1,2),recover(4,1),recover(nil,4)],
 "shift":shift.map{["type":$0.type.rawValue,"flags":$0.flags.rawValue,"key":UInt64($0.getIntegerValueField(.keyboardEventKeycode))]},
 "tab":tab.map{["type":$0.type.rawValue,"flags":$0.flags.rawValue,"key":UInt64($0.getIntegerValueField(.keyboardEventKeycode))]},
 "selected":selected.map{selection($0)},
 "allowed":[loginPreparationMayAct(state:"locked",accessibility:true,processVerified:true),loginPreparationMayAct(state:"unlocked",accessibility:true,processVerified:true),loginPreparationMayAct(state:"no-user",accessibility:true,processVerified:true),loginPreparationMayAct(state:"locked",accessibility:false,processVerified:true),loginPreparationMayAct(state:"locked",accessibility:true,processVerified:false)]]
print(String(data:try! JSONSerialization.data(withJSONObject:report),encoding:.utf8)!)
// No events are posted; this fixture never interacts with the real lock screen.
`);
  const build=spawnSync('/usr/bin/xcrun',['swiftc',resolve('native/login-preparation/Events.swift'),resolve('native/login-preparation/Policy.swift'),join(directory,'main.swift'),'-o',join(directory,'probe')],{encoding:'utf8',timeout:60000});
  expect(build.status,build.stderr).toBe(0);
  const result=spawnSync(join(directory,'probe'),[],{encoding:'utf8',timeout:10000});expect(result.status,result.stderr).toBe(0);
  const data=JSON.parse(result.stdout);
  expect(data.shift).toEqual([{type:12,flags:131072,key:56},{type:12,flags:0,key:56}]);
  expect(data.tab).toEqual([{type:10,flags:0,key:48},{type:11,flags:0,key:48}]);
  expect(data.selected).toEqual(['none','field-1','unsafe','unsafe','none','none','none','unsafe']);
  expect(data.allowed).toEqual([true,false,false,false,false]);
  expect(data.recover).toEqual([true,true,false,false,false]);
  expect(data.reads).toEqual([true,true,false,false,false]);
  expect(data.tabAllowed).toEqual([true,true,false,false,true,true,true,false]);
  expect(data.tabBounded).toEqual([false,false,true,false,false,false]);
 }finally{rmSync(directory,{recursive:true,force:true});}
},70000);
