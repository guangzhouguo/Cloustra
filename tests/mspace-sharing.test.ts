import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MspaceShares} from '../src/server/mspace-shares';

const cleanup:Array<()=>void>=[];
afterEach(()=>{for(const close of cleanup.splice(0))close();});
function setup(){const root=mkdtempSync(join(tmpdir(),'mspace-share-'));const store=new MspaceShares(join(root,'shares.sqlite'));cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});return store;}
const file=(name='hello.c',text='int main(void) { return 0; }')=>({name,bytes:Buffer.from(text)});

it('shares only attached bytes, and requires the specific unexpired invitation for reads and writes',()=>{
 const store=setup(),one=store.create({title:'C 项目',permission:'edit',files:[file()]}),two=store.create({title:'另一个空间',permission:'edit',files:[file('private.txt','secret')]});
 expect(store.manifest(one.id,one.token)).toMatchObject({title:'C 项目',permission:'edit',files:[{name:'hello.c',revision:1}]});
 expect(()=>store.manifest(two.id,one.token)).toThrow();
 expect(()=>store.manifest(one.id,'')).toThrow();
 const manifest=store.manifest(one.id,one.token),id=manifest.files[0].id;
 expect(store.read(one.id,one.token,id).bytes.toString()).toContain('int main');
 expect(JSON.stringify(manifest)).not.toContain(one.token);
 store.revoke(one.id);expect(()=>store.read(one.id,one.token,id)).toThrow();
 const expired=store.create({title:'过期',permission:'read',files:[file()],expiresAt:Date.now()-1});
 expect(()=>store.manifest(expired.id,expired.token)).toThrow();
});

it('preserves concurrent edits instead of overwriting a newer revision, including retry after lost response',()=>{
 const store=setup(),share=store.create({title:'代码',permission:'edit',files:[file()]});const id=store.manifest(share.id,share.token).files[0].id;
 expect(store.write(share.id,share.token,id,1,Buffer.from('first')).revision).toBe(2);
 expect(store.write(share.id,share.token,id,1,Buffer.from('first')).revision).toBe(2);
 expect(()=>store.write(share.id,share.token,id,1,Buffer.from('second'))).toThrow(/新版本/);
 expect(store.read(share.id,share.token,id).bytes.toString()).toBe('first');
 const read=store.create({title:'只读',permission:'read',files:[file()]});
 expect(()=>store.write(read.id,read.token,store.manifest(read.id,read.token).files[0].id,1,Buffer.from('x'))).toThrow(/只读/);
 expect(()=>store.add(read.id,read.token,file('new.txt'))).toThrow(/只读/);
});

it('rejects escaping paths and ambiguous filenames, and supports new artifacts without duplicating retries',()=>{
 const store=setup();
 for(const name of ['../secret','/etc/passwd','a/../../b','a\\b','.env','a/.hidden','CON','a:stream','a/../b'])expect(()=>store.create({title:'x',permission:'edit',files:[file(name)]})).toThrow();
 expect(()=>store.create({title:'x',permission:'edit',files:[file('A.c'),file('a.c')]})).toThrow();
 expect(()=>store.create({title:'x',permission:'edit',files:[file('output'),file('output/result.txt')]})).toThrow();
 const share=store.create({title:'x',permission:'edit',files:[file()]});
 const artifact=store.add(share.id,share.token,file('output/result.txt','done'));
 expect(store.add(share.id,share.token,file('output/result.txt','done')).id).toBe(artifact.id);
 expect(()=>store.add(share.id,share.token,file('output/result.txt','other'))).toThrow();
 expect(()=>store.add(share.id,share.token,file('OUTPUT','directory collision'))).toThrow();
 expect(store.manifest(share.id,share.token).files).toHaveLength(2);
});
