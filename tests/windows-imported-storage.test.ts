import {afterEach,describe,it,expect} from 'vitest';
import {mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {privatePath,secureDirectory,windowsScript} from '../src/shared/private-files.mjs';
import {inferenceDatabase} from '../src/server/brain-inference/database.js';
import {BrainMessageStore} from '../src/server/brain-messages/store.js';
import {MailStore} from '../src/server/mail/store.js';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const root=()=>{const path=mkdtempSync(join(tmpdir(),'windows-imported-store-'));roots.push(path);secureDirectory(path);return path;};
const share=(path:string)=>windowsScript('$a=Get-Acl -LiteralPath $env:TEST_PRIVATE_PATH;$r=New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-1-0","Read","Allow");$a.AddAccessRule($r);Set-Acl -LiteralPath $env:TEST_PRIVATE_PATH -AclObject $a',{env:{TEST_PRIVATE_PATH:path}});

describe.skipIf(process.platform!=='win32')('imported stores keep real Windows privacy',()=>{
 it('creates and reopens inference data with inherited private DACLs',()=>{
  const directory=join(root(),'inference');
  let db=inferenceDatabase(directory,'state.sqlite');db.exec('CREATE TABLE evidence(value TEXT);INSERT INTO evidence VALUES (\'retained\')');db.close();
  expect(privatePath(directory)).toBe(true);expect(privatePath(join(directory,'state.sqlite'))).toBe(true);
  db=inferenceDatabase(directory,'state.sqlite');expect(db.prepare('SELECT value FROM evidence').get()?.value).toBe('retained');db.close();
  share(join(directory,'state.sqlite'));
  expect(()=>inferenceDatabase(directory,'state.sqlite')).toThrow(/权限/);
 });
 it('refuses a pre-existing shared inference directory without repairing its ACL',()=>{
  const directory=join(root(),'shared');mkdirSync(directory);share(directory);
  expect(()=>inferenceDatabase(directory,'state.sqlite')).toThrow(/权限/);
  expect(privatePath(directory)).toBe(false);
 });
 it('stores message identities and mail data privately across reopen',()=>{
  const dataDir=root(),accountId=randomUUID(),brainId=randomUUID();
  const messages=new BrainMessageStore({dataDir,accountId,brainId});messages.close();
  expect(privatePath(join(dataDir,'account-messages',accountId,'messages.sqlite'))).toBe(true);
  const restored=new BrainMessageStore({dataDir,accountId,brainId});restored.close();
  const directory=join(dataDir,'mail');new MailStore(directory).close();
  expect(privatePath(join(directory,'mail.sqlite'))).toBe(true);
  new MailStore(directory).close();share(join(directory,'mail.sqlite'));
  expect(()=>new MailStore(directory)).toThrow(/文件/);
 });
});
