import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm,copyFile,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {beforeAll,afterAll,afterEach,describe,expect,it,vi} from 'vitest';
import {convertOfficeToPdf} from '../src/server/uw/office-preview.js';
import {legacyOfficeSandbox} from '../src/server/uw/legacy-office.js';
import {privatePath,secureDirectory} from '../src/shared/private-files.mjs';
import {fixturePython} from './helpers/python';
// @ts-ignore Shared package build helper.
import {buildWindowsOwnedProcess} from '../scripts/build-windows-owned-process.mjs';

const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch{return false;}};
describe.skipIf(process.platform!=='win32')('Windows Office converter',()=>{
 let root:string,renderer:string;
 beforeAll(async()=>{
  root=await mkdtemp(join(tmpdir(),'win-office-test-'));secureDirectory(root);
  buildWindowsOwnedProcess(resolve('.'),resolve('.local/windows-owned-process'));
  execFileSync(fixturePython,['-c','from docx import Document;from openpyxl import Workbook;import sys;d=Document();d.add_paragraph("Windows preview fixture");d.save(sys.argv[1]);w=Workbook();w.active["A1"]="Preview fixture";w.save(sys.argv[2])',join(root,'source.docx'),join(root,'source.xlsx')],{windowsHide:true});
  const source=join(root,'Renderer.cs');renderer=join(root,'renderer.exe');
  await writeFile(source,'using System;using System.IO;using System.Diagnostics;using System.Reflection;using System.Threading;class Renderer {static void Main(string[] args){if(args.Length==1&&args[0]=="child"){Thread.Sleep(30000);return;}var child=Process.Start(new ProcessStartInfo(Assembly.GetExecutingAssembly().Location,"child"){UseShellExecute=false,CreateNoWindow=true});File.WriteAllLines(Environment.GetEnvironmentVariable("BUTLER_OFFICE_FIXTURE_RECORD"),new[]{Process.GetCurrentProcess().Id.ToString(),child.Id.ToString(),Directory.GetCurrentDirectory()});Thread.Sleep(30000);}}');
  execFileSync(join(process.env.SystemRoot||'C:/Windows','Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/out:'+renderer,source],{windowsHide:true});
 },15000);
 afterEach(()=>vi.unstubAllEnvs());
 afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 it.each(['docx','xlsx'] as const)('renders %s with input and output paths beyond MAX_PATH without modifying its source',async kind=>{
  const directory=join(root,'nested-'.repeat(12),'deep-'.repeat(15),'files-'.repeat(10),kind),input=join(directory,'中文文档.'+kind),output=join(directory,'rendered');
  await mkdir(directory,{recursive:true});await copyFile(join(root,'source.'+kind),input);const original=await readFile(input);
  expect(input.length).toBeGreaterThan(260);const result=await convertOfficeToPdf(input,output,kind);
  expect(result).toBe(join(output,'original.pdf'));expect((await readFile(result)).subarray(0,5).toString()).toBe('%PDF-');expect(await readFile(input)).toEqual(original);
 },90000);
 it.each(['abort','timeout'] as const)('cleans the private workspace and owned rendering descendants after %s',async mode=>{
  const record=join(root,mode+'.txt'),output=join(root,mode),input=join(root,'source.docx'),original=await readFile(input);vi.stubEnv('BUTLER_OFFICE_FIXTURE_RECORD',record);
  const controller=new AbortController();const result=convertOfficeToPdf(input,output,'docx',{soffice:renderer,timeoutMs:mode==='timeout'?2000:15000,signal:controller.signal}).then(()=>undefined,error=>error);
  try{
   let lines:string[]=[];await vi.waitFor(async()=>{lines=(await readFile(record,'utf8')).trim().split(/\r?\n/);expect(lines).toHaveLength(3);},{timeout:10000});
   const pids=lines.slice(0,2).map(Number),work=lines[2];expect(pids.every(alive)).toBe(true);expect(privatePath(work)).toBe(true);
   const profile=await readFile(join(work,'profile/user/registrymodifications.xcu'),'utf8');expect(profile).toContain('MacroSecurityLevel');expect(profile).toContain('<value>3</value>');
   if(mode==='abort')controller.abort();expect(await result).toMatchObject({message:expect.stringMatching(mode==='abort'?/已停止/:/超时/)});
   await vi.waitFor(()=>expect(pids.every(pid=>!alive(pid))).toBe(true),{timeout:5000});await expect(stat(work)).rejects.toMatchObject({code:'ENOENT'});expect(await readFile(input)).toEqual(original);
  }finally{controller.abort();await result;}
 },20000);
 it('continues rejecting legacy DOC conversion without its required platform sandbox',async()=>{
  await expect(legacyOfficeSandbox(renderer,root)).rejects.toThrow(/尚无.*隔离/);
 });
});
