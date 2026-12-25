import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,readFileSync,rmSync,statSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {websiteDevice} from '../website-device.mjs';

test('website device grant survives restart and is isolated by owner, brain, issuer, salt and verifier',t=>{
 const dir=mkdtempSync(join(tmpdir(),'website-grant-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const tokens=new Map();
 const storage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>backend,
  encryptString(value){const key=randomUUID();tokens.set(key,value);return Buffer.from(key);},
  decryptString(value){return tokens.get(value.toString());}};
 let backend='gnome_libsecret';
 const binding={accountId:randomUUID(),brainId:randomUUID()},origin='https://vault.example.test';
 const status={salt:randomUUID(),check:{iv:randomUUID(),data:randomUUID()}};
 const open=(b=binding,url=origin)=>websiteDevice(dir,storage,url,b);
 const grant=randomBytes(96).toString('base64');
 assert.equal(open().load(status),undefined);assert.throws(()=>open().save(status,'invalid'));
 open().save(status,grant);
 const file=join(dir,readdirSync(dir)[0]);
 if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600);
 assert.equal(readFileSync(file).includes(grant),false);
 assert.equal(open().load(status)===grant,true);
 for(const field of ['accountId','brainId'])assert.equal(open({...binding,[field]:randomUUID()}).load(status),undefined);
 assert.equal(open(binding,'https://other.example.test').load(status),undefined);
 assert.equal(open().load({...status,salt:randomUUID()}),undefined);
 assert.equal(open().load({...status,check:{...status.check,data:randomUUID()}}),undefined);
 if(process.platform==='linux')for(backend of ['basic_text','unknown']){
  assert.throws(()=>open().load(status));assert.throws(()=>open().save(status,grant));
 }
 open().clear();assert.equal(open().present(),false);
});
