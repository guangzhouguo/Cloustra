import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,readdirSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import {archiveLinuxBackup,installLinuxOnline,recoverLinuxOnline} from '../updates/stable-linux.mjs';

const digest=data=>createHash('sha256').update(data).digest('hex');
function fixture(t){
 const base=realpathSync(mkdtempSync(join(tmpdir(),'cloustra-linux-install-')));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const dataDir=join(base,'data'),parent=dataDir+' Updates',marker=join(parent,'active.json');
 mkdirSync(dataDir,{mode:0o700});
 const original=join(dataDir,'fixture');
 writeFileSync(original,'kept',{mode:0o600});
 const events=[],messages=[];
 const name='Cloustra-1.2.3-linux-amd64.deb',bytes=Buffer.from('package fixture');
 const installer=join(base,name);
 writeFileSync(installer,bytes,{mode:0o600});
 const host={dataDir,channel:'stable',root:'/opt/cloustra/resources/host',homeURL:'http://127.0.0.1:4317/',
  stop:async()=>{assert.ok(existsSync(marker));events.push('stop');},
  start:async()=>{assert.ok(!existsSync(marker));events.push('resume');}};
 const app={getVersion:()=> '1.2.2',quit:()=>events.push('quit')};
 const browser={language:'en',updateBlocked:async()=>false};
 const status={channel:'stable',version:app.getVersion(),projectRoot:host.root,buildId:'stable-one',owned:true,quarantined:false,launchId:'test',csrfToken:'fixture'};
 const shell={openPath:async file=>{events.push('open');assert.ok(existsSync(marker));assert.equal(basename(file),name);return '';}};
 const args={host,app,dialog:{showMessageBox:async(_,options)=>messages.push(options.message)},
  getBrowser:()=>browser,shell,window:{isDestroyed:()=>false},installer,status,expected:{name,sha256:digest(bytes),size:bytes.length}};
 const deps={platform:'linux',space:async()=>{},request:async(url,opts)=>{
  assert.equal(opts.redirect,'error');
  if(url.endsWith('/status'))return Response.json({...status,quarantined:existsSync(marker)});
  assert.equal(url,host.homeURL+'api/desktop-updates/drain');
  assert.equal(opts.method,'POST');
  assert.equal(opts.headers['X-Butler-Token'],status.csrfToken);
  assert.equal(opts.headers.Origin,'http://127.0.0.1:4317');
  events.push(existsSync(marker)?'drain-locked':'drain');
  return Response.json({busy:false});
 },backup:async(dir,name)=>{
  events.push(name);
  const content=name==='data'?readFileSync(original):Buffer.from('old application');
  writeFileSync(join(dir,name+'.tar'),content,{mode:0o600});
  return digest(content);
 }};
 return {host,app,base,dataDir,parent,marker,original,browser,args,events,messages,run:()=>installLinuxOnline(args,deps),deps};
}
test('Linux installer is opened only after both checks, shutdown and verified backups, with no temporary download dependency',async t=>{
 const f=fixture(t);
 assert.equal(await f.run(),true);
 assert.deepEqual(f.events,['drain','application','drain-locked','stop','data','open','quit']);
 assert.ok(!existsSync(f.marker));
 rmSync(f.args.installer);
 const [id]=readdirSync(f.parent),dir=join(f.parent,id);
 const receipt=JSON.parse(readFileSync(join(dir,'backup.json')));
 assert.equal(receipt.installerSHA256,digest(readFileSync(join(dir,f.args.expected.name))));
 assert.equal(receipt.applicationSHA256,digest(readFileSync(join(dir,'application.tar'))));
 assert.equal(receipt.dataSHA256,digest(readFileSync(join(dir,'data.tar'))));
 assert.equal(readFileSync(f.original,'utf8'),'kept');
 assert.equal(JSON.stringify(receipt).includes(f.args.status.csrfToken),false);
});
test('Work admitted during the app snapshot prevents stopping the host',async t=>{
 const f=fixture(t),request=f.deps.request;
 f.deps.request=(url,opts)=>existsSync(f.marker)&&url.endsWith('/drain')?Response.json({busy:true}):request(url,opts);
 assert.equal(await f.run(),false);
 assert.deepEqual(f.events,['drain','application']);
 assert.ok(!existsSync(f.marker));assert.deepEqual(readdirSync(f.parent),[]);
 assert.match(f.messages[0],/Finish active tasks/);
});
test('The original service restarts if the backup fails or the OS refuses the deb',async t=>{
 for(const stage of ['backup','open','edit','changed']){
  const f=fixture(t),copy=f.deps.backup;
  f.deps.backup=async(dir,name)=>{
   if(name==='data'){
    if(stage==='backup')throw Error('disk full');
    if(stage==='edit')f.browser.updateBlocked=async()=>true;
    if(stage==='changed')writeFileSync(join(dir,f.args.expected.name),'tampered');
   }
   return copy(dir,name);
  };
  if(stage==='open')f.args.shell.openPath=async()=>{f.events.push('open');return 'no package handler';};
  assert.equal(await f.run(),false);
  assert.ok(!existsSync(f.marker));
  assert.equal(f.events.at(-1),'resume');
  assert.equal(f.events.includes('open'),stage==='open');
  assert.equal(f.events.includes('quit'),false);
  assert.equal(readFileSync(f.original,'utf8'),'kept');
 }
});
test('Installation never starts over a competing transaction, forged payload, changed host or redirected data directory',async t=>{
 for(const stage of ['lock','package','owner','redirect','space']){
  const f=fixture(t);
  if(stage==='lock'){
   mkdirSync(f.parent,{mode:0o700});
   writeFileSync(f.marker,'{"format":1,"kind":"other"}',{mode:0o600});
  }
  if(stage==='package')f.args.expected.sha256='0'.repeat(64);
  if(stage==='owner')f.deps.request=async()=>Response.json({...f.args.status,launchId:'other'});
  if(stage==='space')f.deps.space=async()=>{throw Error('not enough space');};
  if(stage==='redirect')symlinkSync(f.dataDir,f.parent);
  assert.equal(await f.run(),false);
  assert.equal(f.events.includes('stop'),false);
  assert.equal(f.events.includes('open'),false);
  if(stage==='lock')assert.equal(JSON.parse(readFileSync(f.marker)).kind,'other');
  assert.equal(readFileSync(f.original,'utf8'),'kept');
 }
});
test('A restarted Linux desktop only releases its own interrupted preparation lock, keeping all recovery material',async t=>{
 const f=fixture(t);
 mkdirSync(f.parent,{mode:0o700});writeFileSync(join(f.parent,'backup'),'preserve');
 for(const [kind,pid,keep] of [['another',99999999,true],['cloustra-linux-deb-v1',process.pid,true],['cloustra-linux-deb-v1',99999999,false]]){
  writeFileSync(f.marker,JSON.stringify({kind,pid,phase:'preparing',format:1,dataDir:f.dataDir}),{mode:0o600});
  await recoverLinuxOnline(f.host);
  assert.equal(existsSync(f.marker),keep);
  assert.equal(readFileSync(join(f.parent,'backup'),'utf8'),'preserve');
 }
});
test('GNU tar verifies a private offline Linux backup without following external symlinks',{skip:process.platform!=='linux'},async t=>{
 const f=fixture(t);
 const archive=join(f.base,'data.tar');
 const outside=join(f.base,'outside');
 writeFileSync(outside,'not-in-the-backup');
 symlinkSync(outside,join(f.dataDir,'link'));
 const sum=await archiveLinuxBackup(f.base,'data',f.dataDir,['.']);
 const bytes=readFileSync(archive);
 assert.equal(sum,digest(bytes));
 assert.equal(bytes.includes('not-in-the-backup'),false);
 assert.equal(bytes.includes('kept'),true);
 await assert.rejects(archiveLinuxBackup(f.base,'data',f.dataDir,['.']),/EEXIST/);
});
