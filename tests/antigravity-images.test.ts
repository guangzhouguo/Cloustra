import {randomUUID} from 'node:crypto';
import {
  chmodSync,existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,
  renameSync,rmSync,symlinkSync,truncateSync,unlinkSync,writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {afterEach,beforeEach,expect,it} from 'vitest';
import {secureDirectory} from '../src/shared/private-files.mjs';
import {stageAntigravityImages} from '../src/server/antigravity-images.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64');
const refused={status:409,delivery:'not-sent'};
let root:string,cwd:string,store:string;
beforeEach(()=>{
  root=realpathSync(mkdtempSync(join(tmpdir(),'ag-images-')));
  cwd=join(root,'授权工作目录 #1');
  mkdirSync(cwd);
  store=join(root,'codex-images');
  secureDirectory(store);
});
afterEach(()=>rmSync(root,{recursive:true,force:true}));

function snapshot(bytes=png,extension='png',parent=store){
  const path=join(parent,randomUUID()+'.'+extension);
  writeFileSync(path,bytes,{flag:'wx',mode:0o600});
  return path;
}
function paths(reference:string){
  return reference.split('\n').slice(1).map(line=>{
    expect(line).toMatch(/^\.\/\.cloustra-images-[a-f0-9-]{36}\/image-\d+\.(png|jpg|gif|webp)$/);
    return join(cwd,line);
  });
}

it('provides independent ordered image copies and workspace-relative paths, including for an image-only prompt',async()=>{
  const first=snapshot(),second=snapshot(gif,'gif');
  const batch=await stageAntigravityImages(cwd,[first,second]);
  expect(batch.reference).not.toContain(root);
  expect(batch.reference).not.toContain(basename(first));
  expect(batch.reference).toContain('图片查看工具');
  const [a,b]=paths(batch.reference);
  expect(readFileSync(a)).toEqual(png);
  expect(readFileSync(b)).toEqual(gif);
  expect(lstatSync(first).nlink).toBe(1);
  if(process.platform!=='win32'){
    expect(lstatSync(dirname(a)).mode&0o077).toBe(0);
    expect(lstatSync(a).mode&0o077).toBe(0);
  }
  const other=await stageAntigravityImages(cwd,[first]);
  expect(dirname(paths(other.reference)[0])).not.toBe(dirname(a));
  batch.validate();
  await batch.cleanup();
  await batch.cleanup();
  expect(existsSync(dirname(a))).toBe(false);
  other.validate();
  await other.cleanup();
  expect(readdirSync(cwd)).toEqual([]);
  expect(readFileSync(first)).toEqual(png);
  expect(readFileSync(second)).toEqual(gif);
});

it('refuses unexpected counts, arbitrary paths and altered snapshots, rolling back a partially staged batch',async()=>{
  const valid=snapshot(),outside=snapshot(png,'png',root),oversize=snapshot();
  truncateSync(oversize,20*1024*1024+1);
  const renamed=join(store,'user-file.png');
  writeFileSync(renamed,png,{mode:0o600});
  for(const invalid of [[],[valid,valid],Array.from({length:11},()=>snapshot()),[outside],[renamed],
    [valid,oversize],[valid,snapshot(gif,'png')],[valid,snapshot(png,'txt')],[valid,snapshot(Buffer.alloc(32))]]){
    await expect(stageAntigravityImages(cwd,invalid)).rejects.toMatchObject(refused);
    expect(readdirSync(cwd)).toEqual([]);
  }
  expect(readFileSync(valid)).toEqual(png);
});

it('rejects foreign links, non-canonical workspaces and shared copies',async()=>{
  const original=snapshot(),linked=join(store,randomUUID()+'.png');
  linkSync(original,linked);
  await expect(stageAntigravityImages(cwd,[linked])).rejects.toMatchObject(refused);
  unlinkSync(linked);
  if(process.platform!=='win32'){
    symlinkSync(original,linked);
    await expect(stageAntigravityImages(cwd,[linked])).rejects.toMatchObject(refused);
    chmodSync(original,0o644);
    await expect(stageAntigravityImages(cwd,[original])).rejects.toMatchObject(refused);
    chmodSync(original,0o600);
  }
  const alias=join(root,'alias');
  symlinkSync(cwd,alias,'junction');
  await expect(stageAntigravityImages(alias,[original])).rejects.toMatchObject(refused);
  const moved=join(root,'outside');
  renameSync(store,moved);
  symlinkSync(moved,store,'junction');
  await expect(stageAntigravityImages(cwd,[original])).rejects.toMatchObject(refused);
  expect(readdirSync(cwd)).toEqual([]);
});

it('preserves user edits, replaced files, and unrelated additions while deleting only untouched copies',async()=>{
  const sources=Array.from({length:4},()=>snapshot());
  const batch=await stageAntigravityImages(cwd,sources);
  const [edited,replaced,linked,original]=paths(batch.reference);
  const extra=join(dirname(edited),'user-note.txt');
  writeFileSync(extra,'keep');
  const changed=Buffer.from(png);
  changed[changed.length-1]^=1;
  writeFileSync(edited,changed);
  renameSync(replaced,join(root,'moved'));
  writeFileSync(replaced,png);
  linkSync(linked,join(root,'extra-link'));
  expect(batch.validate).toThrow();
  await batch.cleanup();
  expect(readFileSync(edited)).toEqual(changed);
  expect(readFileSync(replaced)).toEqual(png);
  expect(readFileSync(extra,'utf8')).toBe('keep');
  expect(existsSync(linked)).toBe(true);
  expect(existsSync(original)).toBe(false);
  for(const source of sources)expect(readFileSync(source)).toEqual(png);
});

it.each(['workspace','stage'])('does not follow a replacement %s directory during validation or cleanup',async target=>{
  const batch=await stageAntigravityImages(cwd,[snapshot()]);
  const [image]=paths(batch.reference);
  const path=target==='workspace'?cwd:dirname(image);
  const moved=join(root,'moved');
  renameSync(path,moved);
  // Even a link back to our exact files must not cross the original grant.
  symlinkSync(moved,path,'junction');
  expect(batch.validate).toThrow();
  await batch.cleanup();
  expect(readFileSync(image)).toEqual(png);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
});
