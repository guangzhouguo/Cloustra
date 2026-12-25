import {it,expect,afterEach} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WebSpacesStore} from '../src/server/web-spaces/store';
import {SpaceSources} from '../src/server/web-spaces/sources';
const cleanup:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
async function fixture(){const dir=await mkdtemp(join(tmpdir(),'web-spaces-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));const store=new WebSpacesStore(join(dir,'spaces.sqlite'));cleanup.push(async()=>store.close());return {dir,store};}
it('keeps multi-page layout and virtual notes independent of actual files, with optimistic revisions',async()=>{
 const {dir,store}=await fixture();const source=new SpaceSources();await writeFile(join(dir,'notes.txt'),'original');const ref=await source.enroll(join(dir,'notes.txt'));
 let space=store.create({title:'研究资料',requestId:randomUUID()});const added=store.addSource(space.id,{source:ref,path:'',name:'notes.txt',pageId:space.homePageId,revision:space.revision,requestId:randomUUID()});space=added.space;
 const second={id:randomUUID(),title:'阅读说明',description:'',blocks:[{id:randomUUID(),type:'files' as const,title:'',text:'',fileIds:[added.file.id]}]};
 const next=structuredClone(space);next.pages.push(second);next.files[0].note='先阅读这一份';next.theme.accent='#224466';const saved=store.save(next);
 expect(saved.revision).toBe(space.revision+1);expect(store.get(space.id).pages[1].blocks[0].fileIds).toEqual([added.file.id]);expect(await readFile(join(dir,'notes.txt'),'utf8')).toBe('original');expect(()=>store.save(next)).toThrow(/更新|修订/);
});
it('shares only explicit files/pages, keeps later pages private, and revokes the capability',async()=>{
 const {store}=await fixture();let space=store.create({title:'资料',requestId:randomUUID()});const privatePage={id:randomUUID(),title:'private',description:'',blocks:[]};space=store.save({...space,pages:[...space.pages,privatePage]});
 const grant=store.share(space.id,{requestId:randomUUID(),pageIds:[space.homePageId],fileIds:[],download:true,includeChildren:false});
 expect(store.guest(grant.id,grant.token).space.pages.map(p=>p.id)).toEqual([space.homePageId]);expect(()=>store.guest(grant.id,'wrong')).toThrow();
 space=store.save({...space,pages:[...space.pages,{id:randomUUID(),title:'new private',description:'',blocks:[]}]});expect(store.guest(grant.id,grant.token).space.pages).toHaveLength(1);
 store.revoke(space.id,grant.id);expect(()=>store.guest(grant.id,grant.token)).toThrow(/撤销|无效/);
});
it('confines directory mappings, rejects symlinks and does not return private absolute paths',async()=>{
 const {dir}=await fixture(),sources=new SpaceSources();const root=join(dir,'mapped');await mkdir(root);await writeFile(join(root,'hello.txt'),'hello');await writeFile(join(dir,'outside.txt'),'private');await symlink(join(dir,'outside.txt'),join(root,'link.txt'));
 const ref=await sources.enroll(root);const listing=await sources.list(ref,'');expect(listing.items.find(v=>v.name==='hello.txt')?.kind).toBe('file');expect(listing.items.some(v=>v.name==='link.txt')).toBe(false);expect(JSON.stringify(listing)).not.toContain(dir);
 const file=await sources.describe(ref,'hello.txt');expect(file.size).toBe(5);await expect(sources.describe(ref,'../outside.txt')).rejects.toThrow();await expect(sources.describe(ref,'link.txt')).rejects.toThrow();
});
it('deduplicates mutation receipts without treating a reused request id as new work',async()=>{
 const {store}=await fixture(),requestId=randomUUID();const a=store.create({title:'same',requestId}),b=store.create({title:'same',requestId});expect(a).toEqual(b);expect(store.list()).toHaveLength(1);expect(()=>store.create({title:'different',requestId})).toThrow(/编号|请求/);
});
it('rejects dangling links and unsafe paths instead of partially saving a page',async()=>{
 const {store}=await fixture();const space=store.create({title:'safe',requestId:randomUUID()});const next=structuredClone(space);next.pages[0].blocks.push({id:randomUUID(),type:'link',title:'',text:'',pageId:randomUUID(),fileIds:[]});expect(()=>store.save(next)).toThrow();expect(store.get(space.id).revision).toBe(0);
});
it('invalidates old media tickets when the shared selection changes',async()=>{
 const {store}=await fixture();const doc=store.create({title:'live',requestId:randomUUID()});const share=store.share(doc.id,{requestId:randomUUID(),pageIds:[doc.homePageId],fileIds:[],download:true});
 const next=store.updateGrant(doc.id,share.id,{requestId:randomUUID(),pageIds:[doc.homePageId],fileIds:[],download:false});expect(next.revision).toBe(2);expect(store.guest(share.id,share.token).download).toBe(false);
});
it('recovers owner share management after reopening, updates expiry and scopes cover files',async()=>{
 const {store,dir}=await fixture();await writeFile(join(dir,'cover.png'),'test');const sources=new SpaceSources();let d=store.create({title:'covers',requestId:randomUUID()});const added=store.addSource(d.id,{source:await sources.enroll(join(dir,'cover.png')),path:'',name:'cover.png',pageId:d.homePageId,revision:d.revision,requestId:randomUUID()});d=added.space;d.pages[0].coverFileId=added.file.id;d=store.save(d);
 const g=store.share(d.id,{requestId:randomUUID(),pageIds:[d.homePageId],fileIds:[],download:true});expect(store.grants(d.id)[0].token).toBe(g.token);expect(store.guest(g.id,g.token).space.pages[0].coverFileId).toBe(added.file.id);
 const expiresAt=Date.now()+60000;store.updateGrant(d.id,g.id,{requestId:randomUUID(),pageIds:[d.homePageId],fileIds:[],download:false,expiresAt});expect(store.guest(g.id,g.token).expiresAt).toBe(expiresAt);
 store.revoke(d.id,g.id);expect(store.grants(d.id)[0].revoked).toBe(true);
});
it('repairs shared navigation when an authorized parent is removed from the live space',async()=>{const {store}=await fixture();let d=store.create({title:'live pages',requestId:randomUUID()});const parent={id:randomUUID(),title:'parent',description:'',blocks:[]},child={id:randomUUID(),parentId:parent.id,title:'child',description:'',blocks:[]};d=store.save({...d,pages:[...d.pages,parent,child]});const grant=store.share(d.id,{requestId:randomUUID(),pageIds:[parent.id,child.id],fileIds:[],download:true});d=store.save({...d,pages:d.pages.filter(p=>p.id!==parent.id).map(p=>({...p,parentId:undefined}))});const visible=store.guest(grant.id,grant.token).space;expect(visible.homePageId).toBe(child.id);expect(visible.pages).toHaveLength(1);});
it('rejects a mapped directory exchanged for a symlink after path resolution',async()=>{const {dir}=await fixture(),sources=new SpaceSources(),root=join(dir,'root'),outside=join(dir,'outside');await mkdir(root);await mkdir(outside);await writeFile(join(root,'file.txt'),'allowed');await writeFile(join(outside,'file.txt'),'outside');const ref=await sources.enroll(root),resolve=(sources as any).resolved.bind(sources);let swapped=false;(sources as any).resolved=async(...args:any[])=>{const path=await resolve(...args);if(!swapped){swapped=true;const fs=await import('node:fs/promises');await fs.rename(root,root+'-before');await symlink(outside,root);}return path;};await expect(sources.describe(ref,'file.txt')).rejects.toThrow(/变化|链接|范围/);});
it('groups newly mapped files into one configurable card grid',async()=>{const {store,dir}=await fixture(),sources=new SpaceSources();let d=store.create({title:'grid',requestId:randomUUID()});for(const name of ['one.txt','two.txt']){const path=join(dir,name);await writeFile(path,name);d=store.addSource(d.id,{source:await sources.enroll(path),path:'',name,pageId:d.homePageId,revision:d.revision,requestId:randomUUID()}).space;}const grids=d.pages[0].blocks.filter(b=>b.type==='files');expect(grids).toHaveLength(1);expect(grids[0].fileIds).toHaveLength(2);});
it('does not silently substitute a new file or directory at an enrolled path',async()=>{const {dir}=await fixture(),sources=new SpaceSources(),path=join(dir,'public.txt');await writeFile(path,'public');const fileRef=await sources.enroll(path);const fs=await import('node:fs/promises');await fs.rename(path,path+'.before');await writeFile(path,'new private file');await expect(sources.describe(fileRef,'')).rejects.toThrow(/来源|替换|确认/);const root=join(dir,'folder');await mkdir(root);await writeFile(join(root,'inside.txt'),'public');const folderRef=await sources.enroll(root);await fs.rename(root,root+'-before');await mkdir(root);await writeFile(join(root,'inside.txt'),'private replacement');await expect(sources.describe(folderRef,'inside.txt')).rejects.toThrow(/来源|替换|确认/);});
