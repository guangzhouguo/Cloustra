import { fixturePython } from './helpers/python.js';
import { afterEach,beforeEach,expect,it } from 'vitest';
import { mkdtemp,realpath,readFile,writeFile,readdir,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { UwDocuments,documentSaveSchema } from '../src/server/uw/documents';
import sharp from 'sharp';
const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const python=resolve('.local/pdf-editor-venv/bin/python');
let home:string,pdf:string,documents:UwDocuments;
beforeEach(async()=>{
  home=await mkdtemp(join(tmpdir(),'uw-documents-'));pdf=join(home,'source.pdf');
  execFileSync(python,['-c',`import pymupdf,sys\nd=pymupdf.open();p=d.new_page(width=600,height=800);p.insert_text((60,90),'Original heading',fontsize=14);p.insert_text((60,350),'Keep this line',fontsize=12);d.save(sys.argv[1])`,pdf]);
  documents=new UwDocuments({directory:join(home,'private'),python});
});
afterEach(async()=>{await rm(home,{recursive:true,force:true});});
it('edits actual PDF text and layout, retains original bytes, and renders the resulting revision',async()=>{
  const before=await readFile(pdf),doc=await documents.open(thread,pdf),page=await documents.page(thread,doc.id,1);
  const block=page.blocks.find(b=>b.text.includes('Original heading'))!;
  const result=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'replaceText',blockId:block.id,text:'Moved heading',fontSize:20,rect:{x:.4,y:.25,width:.5,height:.1}}]});
  expect(result.revision).toBe(1);expect(await readFile(pdf)).toEqual(before);
  const after=await documents.page(thread,doc.id,1,1);
  expect(after.blocks.map(b=>b.text).join('\n')).toContain('Moved heading');
  expect(after.blocks.map(b=>b.text).join('\n')).not.toContain('Original heading');
  expect(after.blocks.find(b=>b.text.includes('Moved heading'))!.rect.x).toBeGreaterThan(.39);
  expect(after.blocks.find(b=>b.text.includes('Moved heading'))!.fontSize).toBeCloseTo(20,1);
  expect(after.blocks.some(b=>b.text.includes('Keep this line'))).toBe(true);
  expect((await documents.png(thread,doc.id,1,1)).bytes.subarray(1,4).toString()).toBe('PNG');
  expect((await documents.download(thread,doc.id,1)).mime).toBe('application/pdf');
});
it('renders Chinese text as searchable PDF text',async()=>{
  const doc=await documents.open(thread,pdf);
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'text',text:'中文批注：请调整版式',fontSize:18,rect:{x:.1,y:.6,width:.8,height:.12},color:'#c02020'}]});
  expect((await documents.page(thread,doc.id,1)).blocks.map(b=>b.text).join('')).toContain('中文批注：请调整版式');
});
it('removes selected PDF text while keeping unrelated text and stable reopen identity',async()=>{
  const doc=await documents.open(thread,pdf),page=await documents.page(thread,doc.id,1);
  const block=page.blocks.find(block=>block.text.includes('Original heading'))!;
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'replaceText',blockId:block.id,text:''}]});
  expect((await documents.page(thread,doc.id,1)).blocks.map(block=>block.text)).toEqual(['Keep this line']);
  expect(await documents.open(thread,pdf)).toMatchObject({id:doc.id,revision:1});
});
it('imports uploaded bytes as an immutable scoped source and rejects an archived-thread save',async()=>{
  let archived=false;
  documents=new UwDocuments({directory:join(home,'private'),python,assertThread:async()=>{if(archived)throw Object.assign(Error('archived'),{status:409});}});
  const bytes=await readFile(pdf),doc=await documents.openBytes(thread,bytes,'uploaded.pdf');
  expect(doc.sourcePath.startsWith(join(home,'private'))).toBe(true);
  expect((await documents.download(thread,doc.id,0)).bytes).toEqual(bytes);
  archived=true;
  await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:0,y:0,width:.1,height:.1}}]})).rejects.toMatchObject({status:409});
  await expect(documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()})).rejects.toMatchObject({status:409});
});
it('rejects stale revisions and cross-thread access before writing, while replaying exact save requests after restart',async()=>{
  const doc=await documents.open(thread,pdf),request={requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect' as const,rect:{x:.1,y:.1,width:.2,height:.1}}]};
  const saved=await documents.save(thread,doc.id,request);
  documents=new UwDocuments({directory:join(home,'private'),python});
  expect(await documents.save(thread,doc.id,request)).toEqual(saved);
  await expect(documents.save(thread,doc.id,{...request,requestId:randomUUID()})).rejects.toMatchObject({status:409});
  await expect(documents.save(thread,doc.id,{...request,edits:[{...request.edits[0],color:'#ff0000'}]})).rejects.toMatchObject({status:409});
  await expect(documents.get(other,doc.id)).rejects.toMatchObject({status:404});
  await expect(documents.download(other,doc.id,1)).rejects.toMatchObject({status:404});
  expect((await documents.list(thread)).items.map(d=>d.id)).toEqual([doc.id]);
  expect((await documents.list(other)).items).toEqual([]);
});
it('serializes concurrent saves so only one wins a revision',async()=>{
  const doc=await documents.open(thread,pdf);
  const results=await Promise.allSettled([.1,.3].map(x=>documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x,y:.1,width:.1,height:.1}}]})));
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);
});
it('prepares one persistent dispatch with exact revision paths and screenshot attachment identities',async()=>{
  let prepares=0;
  const options={directory:join(home,'private'),python,prepareImages:async(paths:string[])=>{prepares++;expect(paths).toHaveLength(1);expect((await readFile(paths[0])).subarray(1,4).toString()).toBe('PNG');return ['33333333-3333-4333-8333-333333333333'];}};
  documents=new UwDocuments(options);const doc=await documents.open(thread,pdf);
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.2,height:.2}}]});
  const request={requestId:randomUUID(),note:'Please inspect my change'};
  const first=await documents.buildDispatch(thread,doc.id,1,request);
  expect(first.text).toContain(pdf);expect(first.text).toContain('第 1 页');expect(first.text).toContain('Please inspect my change');
  expect(first.attachmentIds).toHaveLength(1);
  documents=new UwDocuments(options);
  expect(await documents.buildDispatch(thread,doc.id,1,request)).toEqual(first);expect(prepares).toBe(1);
  await expect(documents.buildDispatch(thread,doc.id,1,{...request,note:'Different'})).rejects.toMatchObject({status:409});
  await expect(documents.buildDispatch(other,doc.id,1,request)).rejects.toMatchObject({status:404});
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[{page:1,type:'rect',rect:{x:.5,y:.5,width:.2,height:.2}}]});
  expect(await documents.buildDispatch(thread,doc.id,1,request)).toEqual(first);expect(prepares).toBe(1);
  await expect(documents.buildDispatch(thread,doc.id,1,{requestId:randomUUID()})).rejects.toMatchObject({status:409});
});
it('puts the user request before a concise image edit report and references each file only once',async()=>{
  const image=join(home,'upload.png');execFileSync(python,['-c',`import pymupdf,sys\np=pymupdf.Pixmap(pymupdf.csRGB,pymupdf.IRect(0,0,300,200),False);p.clear_with(255);p.save(sys.argv[1])`,image]);
  const doc=await documents.openBytes(thread,await readFile(image),'我的图片.png');
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'text',text:'测试',fontSize:18,rect:{x:.1,y:.2,width:.7,height:.3}}]});
  const request=await documents.buildDispatch(thread,doc.id,1,{requestId:randomUUID(),note:'  请把新增文字改为蓝色。  '});
  expect(request.text.startsWith('请把新增文字改为蓝色。\n')).toBe(true);
  expect(request.text).toContain('添加文字“测试”');
  const paths=[...request.text.matchAll(/\]\(<([^>]+)>\)/gu)].map(match=>match[1]);
  expect(paths).toHaveLength(2);expect(new Set(paths).size).toBe(2);
  expect(paths.filter(path=>path===doc.sourcePath)).toHaveLength(1);
  expect(paths.some(path=>path.includes('revision-1-')&&path.endsWith('.png'))).toBe(true);
  expect(request.text.length).toBeLessThan(800);
});
it('sends one snapshot link for an unchanged uploaded PDF without repeated source references',async()=>{
  const doc=await documents.openBytes(thread,await readFile(pdf),'上传文件.pdf');
  const request=await documents.buildDispatch(thread,doc.id,0,{requestId:randomUUID()});
  expect(request.text).toContain('PDF');
  const paths=[...request.text.matchAll(/\]\(<([^>]+)>\)/gu)].map(match=>match[1]);
  expect(paths).toEqual([doc.sourcePath]);
});
it('reports the most recent replacement and deletion instead of repeating superseded text edits',async()=>{
  const doc=await documents.open(thread,pdf);
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'text',text:'旧文字',fontSize:18,rect:{x:.1,y:.6,width:.7,height:.12}}]});
  const page=await documents.page(thread,doc.id,1),added=page.blocks.find(block=>block.text==='旧文字')!,heading=page.blocks.find(block=>block.text==='Original heading')!;
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[
    {page:1,type:'replaceText',blockId:added.id,text:'新文字',fontSize:18,rect:{x:.1,y:.6,width:.7,height:.12}},
    {page:1,type:'replaceText',blockId:heading.id,text:''},
  ]});
  const request=await documents.buildDispatch(thread,doc.id,2,{requestId:randomUUID()});
  expect(request.text).toContain('最近修改');expect(request.text).toContain('第 1 页');
  expect(request.text).toContain('替换文字为“新文字”');expect(request.text).toContain('删除文字');
  expect(request.text).not.toContain('旧文字');
});
it('edits local images into PNG copies, without overwriting the input image',async()=>{
  const image=join(home,'source.png');execFileSync(python,['-c',`import pymupdf,sys\np=pymupdf.Pixmap(pymupdf.csRGB,pymupdf.IRect(0,0,200,100),False);p.clear_with(255);p.save(sys.argv[1])`,image]);
  const before=await readFile(image),doc=await documents.open(thread,image);
  expect(doc).toMatchObject({kind:'image',pageCount:1});
  expect(await documents.page(thread,doc.id,1)).toMatchObject({width:200,height:100});
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'ink',points:[{x:.1,y:.1},{x:.8,y:.8}],color:'#ff0000'}]});
  expect(await readFile(image)).toEqual(before);
  const edited=(await documents.download(thread,doc.id,1)).bytes;
  expect(edited).not.toEqual(before);expect(edited.readUInt32BE(16)).toBe(200);expect(edited.readUInt32BE(20)).toBe(100);
});
it('rejects rotated pages explicitly and does not persist a partial document',async()=>{
  execFileSync(python,['-c',`import pymupdf,sys\nd=pymupdf.open(sys.argv[1]);d[0].set_rotation(90);d.saveIncr()`,pdf]);
  await expect(documents.open(thread,pdf)).rejects.toMatchObject({status:422});
  expect((await documents.list(thread)).items).toEqual([]);
});
it('does not commit invalid block references, overflowing text or out-of-page geometry',async()=>{
  const doc=await documents.open(thread,pdf);
  await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'replaceText',blockId:'missing',text:'bad'}]})).rejects.toMatchObject({status:409});
  await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'text',rect:{x:.1,y:.1,width:.01,height:.01},text:'Does not fit',fontSize:30}]})).rejects.toMatchObject({status:422});
  await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.9,y:0,width:.2,height:.1}}]})).rejects.toBeTruthy();
  expect((await documents.get(thread,doc.id)).revision).toBe(0);
});
it('rejects replacing overlapping text instead of redacting neighboring unedited characters',async()=>{
  execFileSync(python,['-c',`import pymupdf,sys\nd=pymupdf.open(sys.argv[1]);d[0].insert_text((60,700),'Other paragraph',fontsize=12);d.saveIncr()`,pdf]);
  const doc=await documents.open(thread,pdf),page=await documents.page(thread,doc.id,1);
  const original=page.blocks.find(block=>block.text==='Original heading')!;
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'replaceText',blockId:original.id,text:'Moved heading',fontSize:24,rect:{x:.2,y:.4,width:.6,height:.1}}]});
  const overlap=await documents.page(thread,doc.id,1),moved=overlap.blocks.find(block=>block.text==='Moved heading')!;
  expect(overlap.blocks.some(block=>block.text==='Keep this line')).toBe(true);
  await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[{page:1,type:'replaceText',blockId:moved.id,text:'Moved again',rect:{x:.2,y:.1,width:.6,height:.1}}]})).rejects.toMatchObject({status:422});
  expect((await documents.get(thread,doc.id)).revision).toBe(1);
  expect((await documents.page(thread,doc.id,1)).blocks.map(block=>block.text)).toContain('Keep this line');
  await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[{page:1,type:'replaceText',blockId:moved.id,text:''}]})).rejects.toMatchObject({status:422});
  const neighbor=overlap.blocks.find(block=>block.text==='Keep this line')!;
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:1,edits:[
    {page:1,type:'replaceText',blockId:moved.id,text:'Moved safely',fontSize:20,rect:{x:.2,y:.1,width:.6,height:.1}},
    {page:1,type:'replaceText',blockId:neighbor.id,text:'Keep this line',fontSize:12,rect:{x:.1,y:.5,width:.6,height:.1}},
  ]});
  expect((await documents.page(thread,doc.id,1)).blocks.map(block=>block.text)).toEqual(expect.arrayContaining(['Moved safely','Keep this line','Other paragraph']));
});

it('persists translucent PDF highlights without changing searchable text, unaffected pixels or later pages',async()=>{
  execFileSync(python,['-c',`import pymupdf,sys
d=pymupdf.open(sys.argv[1]);p=d.new_page(width=600,height=800);p.insert_text((60,90),'Untouched second page',fontsize=14);d.saveIncr()`,pdf]);
  const before=await readFile(pdf),doc=await documents.open(thread,pdf);
  const original=await sharp((await documents.png(thread,doc.id,1,0)).bytes).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const second=(await documents.png(thread,doc.id,2,0)).bytes;
  const request={requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight' as const,rect:{x:.08,y:.075,width:.5,height:.08}}]};
  const saved=await documents.save(thread,doc.id,request);expect(saved.revision).toBe(1);
  expect(await readFile(pdf)).toEqual(before);
  documents=new UwDocuments({directory:join(home,'private'),python});
  expect(await documents.open(thread,pdf)).toMatchObject({id:doc.id,revision:1});
  expect(await documents.save(thread,doc.id,request)).toEqual(saved);
  expect((await documents.page(thread,doc.id,1)).blocks.map(block=>block.text)).toEqual(['Original heading','Keep this line']);
  expect((await documents.page(thread,doc.id,2)).blocks.map(block=>block.text)).toEqual(['Untouched second page']);
  expect((await documents.png(thread,doc.id,2,1)).bytes).toEqual(second);
  const output=join(home,'highlight.pdf');await writeFile(output,(await documents.download(thread,doc.id,1)).bytes);
  const preserved=JSON.parse(execFileSync(python,['-c',`import pymupdf,json,sys
a=pymupdf.open(sys.argv[1]);b=pymupdf.open(sys.argv[2]);draw=b[0].get_drawings()[-1];print(json.dumps({'textEqual':[p.get_text() for p in a]==[p.get_text() for p in b],'fill':draw['fill'],'opacity':draw['fill_opacity'],'stroke':draw['color']}))`,pdf,output],{encoding:'utf8'}));
  expect(preserved.textEqual).toBe(true);expect(preserved.fill).toEqual([1,expect.closeTo(224/255,5),expect.closeTo(102/255,5)]);
  expect(preserved.opacity).toBeCloseTo(.32,5);expect(preserved.stroke).toBeNull();
  const edited=await sharp((await documents.png(thread,doc.id,1,1)).bytes).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const rgb=(data:Buffer,x:number,y:number)=>[...data.subarray((y*edited.info.width+x)*3,(y*edited.info.width+x)*3+3)];
  const yellow=rgb(edited.data,200,140);expect(yellow[0]).toBe(255);expect(yellow[1]).toBeGreaterThanOrEqual(243);expect(yellow[1]).toBeLessThanOrEqual(247);expect(yellow[2]).toBeGreaterThanOrEqual(202);expect(yellow[2]).toBeLessThanOrEqual(207);
  expect(rgb(edited.data,800,600)).toEqual(rgb(original.data,800,600));
  let checkedInk=false;
  for(let y=150;y<182&&!checkedInk;y++)for(let x=120;x<360;x++)if(rgb(original.data,x,y).every(value=>value<15)){
    const ink=rgb(edited.data,x,y);expect(Math.max(...ink)).toBeLessThan(105);checkedInk=true;break;
  }
  expect(checkedInk).toBe(true);
  const dispatch=await documents.buildDispatch(thread,doc.id,1,{requestId:randomUUID(),note:'看看高亮处'});
  expect(dispatch.text).toContain('第 1 页：添加高亮标注');expect(dispatch.text).not.toContain('添加方框标注');
});
it('saves actual image highlight pixels, including custom color, and retains them after reopening',async()=>{
  const image=join(home,'highlight-source.png');
  execFileSync(python,['-c',`import pymupdf,sys
d=pymupdf.open();p=d.new_page(width=200,height=100);p.draw_rect(pymupdf.Rect(40,30,60,50),fill=(0,0,0),color=None);p.get_pixmap(alpha=False).save(sys.argv[1])`,image]);
  const before=await readFile(image),doc=await documents.open(thread,image);
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[
    {page:1,type:'highlight',rect:{x:.1,y:.1,width:.4,height:.5}},
    {page:1,type:'highlight',rect:{x:.6,y:.1,width:.3,height:.5},color:'#00ff00'},
  ]});
  documents=new UwDocuments({directory:join(home,'private'),python});
  expect(await documents.open(thread,image)).toMatchObject({id:doc.id,revision:1});expect(await readFile(image)).toEqual(before);
  const result=await documents.download(thread,doc.id,1),edited=await sharp(result.bytes).removeAlpha().raw().toBuffer({resolveWithObject:true});
  expect(result.mime).toBe('image/png');expect(edited.info).toMatchObject({width:200,height:100});
  const rgb=(x:number,y:number)=>[...edited.data.subarray((y*200+x)*3,(y*200+x)*3+3)];
  expect(rgb(25,20)[2]).toBeGreaterThan(200);expect(rgb(25,20)[2]).toBeLessThan(210);
  expect(Math.max(...rgb(45,40))).toBeLessThan(100);
  const green=rgb(140,20);expect(green[1]).toBe(255);expect(green[0]).toBeGreaterThan(169);expect(green[0]).toBeLessThan(177);expect(green[2]).toBe(green[0]);
  expect(rgb(10,80)).toEqual([255,255,255]);
  expect((await documents.buildDispatch(thread,doc.id,1,{requestId:randomUUID()})).text).toContain('添加高亮标注（2处）');
});
it('requires bounded nonempty highlight rectangles before saving, while accepting existing edit types',async()=>{
  const doc=await documents.open(thread,pdf);
  for(const rect of [undefined,{x:0,y:0,width:0,height:.1},{x:.9,y:0,width:.2,height:.1},{x:0,y:0,width:.2,height:NaN}]){
    await expect(documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight',rect}]})).rejects.toBeTruthy();
  }
  expect((await documents.get(thread,doc.id)).revision).toBe(0);
  expect(documentSaveSchema.safeParse({requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight',rect:{x:0,y:0,width:.1,height:.1}}]}).success).toBe(true);
  for(const edit of [
    {type:'rect',rect:{x:0,y:0,width:.1,height:.1}}, {type:'ink',points:[{x:0,y:0},{x:1,y:1}]},
    {type:'text',text:'legacy',rect:{x:0,y:0,width:.1,height:.1}}, {type:'replaceText',blockId:'block-0',text:'legacy'},
  ])expect(documentSaveSchema.safeParse({requestId:randomUUID(),revision:0,edits:[{page:1,...edit}]}).success).toBe(true);
});

it('reads all page dimensions without previews and scopes them to an existing immutable revision',async()=>{
  execFileSync(python,['-c',`import pymupdf,sys
d=pymupdf.open(sys.argv[1]);d.new_page(width=300,height=500);d.new_page(width=900,height=400);d.saveIncr()`,pdf]);
  const doc=await documents.open(thread,pdf),sizes={pages:[{page:1,width:600,height:800},{page:2,width:300,height:500},{page:3,width:900,height:400}]};
  expect(await documents.pageSizes(thread,doc.id)).toEqual(sizes);
  const files=await readdir(join(home,'private',doc.id));expect(files.sort()).toEqual(['manifest.json','original.pdf']);
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:2,type:'highlight',rect:{x:.1,y:.1,width:.3,height:.1}}]});
  documents=new UwDocuments({directory:join(home,'private'),python});
  expect(await documents.pageSizes(thread,doc.id,0)).toEqual(sizes);expect(await documents.pageSizes(thread,doc.id,1)).toEqual(sizes);
  expect(await documents.pageSizes(thread,doc.id)).toEqual(sizes);
  await expect(documents.pageSizes(thread,doc.id,2)).rejects.toMatchObject({status:404});
  await expect(documents.pageSizes(other,doc.id,1)).rejects.toMatchObject({status:404});
  await expect(documents.pageSizes(thread,randomUUID())).rejects.toMatchObject({status:404});
  expect((await readdir(join(home,'private',doc.id))).some(name=>name.startsWith('preview-'))).toBe(false);
});
it('uses normalized image pixels for its single-page dimensions',async()=>{
  const image=await sharp({create:{width:320,height:180,channels:3,background:'white'}}).png().toBuffer();
  const doc=await documents.openBytes(thread,image,'image.png');
  expect(await documents.pageSizes(thread,doc.id)).toEqual({pages:[{page:1,width:320,height:180,sourceBytes:image.length}]});
});

it('refreshes a changed source into a new snapshot while retaining edited history across restart',async()=>{
  const image=join(home,'live.png');
  const first=await sharp({create:{width:160,height:100,channels:3,background:'white'}}).png().toBuffer();
  const second=await sharp({create:{width:160,height:100,channels:3,background:'blue'}}).png().toBuffer();
  await writeFile(image,first);
  const original=await documents.open(thread,image);
  const edited=await documents.save(thread,original.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'ink',points:[{x:.1,y:.1},{x:.8,y:.8}],color:'#ff0000'}]});
  const editedBytes=(await documents.download(thread,edited.id,1)).bytes;
  await writeFile(image,second);
  const refreshed=await documents.refresh(thread),current=refreshed.items.find(item=>item.id!==original.id)!;
  expect(current).toMatchObject({revision:0,sourcePath:original.sourcePath});
  expect(current.sourceKey).toBe(original.sourceKey);
  expect(refreshed.items.find(item=>item.id===original.id)).toMatchObject({revision:1,latestSourceId:current.id});
  expect((await documents.download(thread,current.id,0)).bytes).toEqual(second);
  expect((await documents.download(thread,original.id,1)).bytes).toEqual(editedBytes);
  documents=new UwDocuments({directory:join(home,'private'),python});
  expect((await documents.list(thread)).items).toHaveLength(2);
  expect((await documents.refresh(thread)).items).toHaveLength(2);
  expect((await documents.list(other)).items).toHaveLength(0);
});
it('retains a missing source snapshot and clears the missing marker when the source returns',async()=>{
  const before=await readFile(pdf),doc=await documents.open(thread,pdf);
  await rm(pdf);
  expect((await documents.refresh(thread)).items).toEqual([expect.objectContaining({id:doc.id,sourceMissing:true})]);
  expect((await documents.download(thread,doc.id,0)).bytes).toEqual(before);
  await writeFile(pdf,before);
  expect((await documents.refresh(thread)).items).toEqual([expect.objectContaining({id:doc.id,sourceMissing:false})]);
});
it('keeps the previously imported source readable when an update is unsupported',async()=>{
  const doc=await documents.open(thread,pdf),before=(await documents.download(thread,doc.id,0)).bytes;
  await writeFile(pdf,'incomplete replacement');
  const result=await documents.refresh(thread);
  expect(result.items).toHaveLength(1);expect(result.items[0].sourceError).toBeTruthy();
  expect((await documents.download(thread,doc.id,0)).bytes).toEqual(before);
});

it.each(['docx','pptx'] as const)('imports %s into a PDF preview, retains Office original and sends accurately named links',async(kind)=>{
  const runtimePython=fixturePython;
  const path=join(home,`说明书.${kind}`);
  const create=kind==='docx'?`from docx import Document\nimport sys\nd=Document();d.add_heading('Magic Space document',0);d.add_paragraph('Office original remains intact.');d.save(sys.argv[1])`:`from pptx import Presentation\nimport sys\nd=Presentation();s=d.slides.add_slide(d.slide_layouts[1]);s.shapes.title.text='Magic Space slide';s.placeholders[1].text='Office original remains intact.';d.save(sys.argv[1])`;
  execFileSync(runtimePython,['-c',create,path]);
  const bytes=await readFile(path),doc=await documents.open(thread,path);
  expect(doc).toMatchObject({kind:'pdf',originalKind:kind,pageCount:1,revision:0,name:`说明书.${kind}`});
  expect(doc.originalDownloadUrl).toContain(`/documents/${doc.id}/original/download`);
  expect((await documents.download(thread,doc.id,0)).mime).toBe('application/pdf');
  expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(bytes);
  expect((await documents.page(thread,doc.id,1)).blocks.map(block=>block.text).join('\n')).toContain(kind==='docx'?'Magic Space document':'Magic Space slide');
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight',rect:{x:.1,y:.1,width:.5,height:.1}}]});
  const message=await documents.buildDispatch(thread,doc.id,1,{requestId:randomUUID(),note:'看看高亮'});
  expect(message.text).toContain('PDF 批注版');expect(message.text).toContain(kind==='docx'?'Word 原文件':'PPT 原文件');
  expect(message.text).toContain('.pdf');expect(message.text).toContain(`说明书.${kind}`);
  expect(await readFile(path)).toEqual(bytes);
  await expect(documents.downloadOriginal(other,doc.id)).rejects.toMatchObject({status:404});
},30000);

it('edits Word source text while preserving paragraph/run style, original file and prior annotated revision',async()=>{
  const runtimePython=fixturePython,path=join(home,'styled.docx');
  execFileSync(runtimePython,['-c',`from docx import Document\nimport sys\nd=Document();p=d.add_paragraph(style='Title');p.add_run('Original source').bold=True;d.add_paragraph('Keep this paragraph');d.save(sys.argv[1])`,path]);
  const original=await readFile(path),doc=await documents.open(thread,path);
  await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'highlight',rect:{x:.1,y:.1,width:.5,height:.1}}]});
  const annotated=(await documents.download(thread,doc.id,1)).bytes;
  const content=await documents.content(thread,doc.id,1),block=content.sections[0].blocks.find(block=>block.text==='Original source')!;
  const request={requestId:randomUUID(),revision:1,changes:[{id:block.id,text:'Edited source'}]};
  const saved=await documents.saveContent(thread,doc.id,request);
  expect(saved.revision).toBe(2);expect(saved.nativeDownloadUrl).toContain('revision=2');
  expect((await documents.content(thread,doc.id,2)).sections[0].blocks.map(block=>block.text)).toEqual(['Edited source','Keep this paragraph']);
  expect((await documents.content(thread,doc.id,0)).sections[0].blocks[0].text).toBe('Original source');
  expect((await documents.download(thread,doc.id,1)).bytes).toEqual(annotated);
  const native=await documents.downloadNative(thread,doc.id,2),file=join(home,'edited.docx');await writeFile(file,native.bytes);
  const info=JSON.parse(execFileSync(runtimePython,['-c',`from docx import Document\nimport json,sys\nd=Document(sys.argv[1]);p=d.paragraphs[0];print(json.dumps({'text':p.text,'style':p.style.name,'bold':p.runs[0].bold}))`,file],{encoding:'utf8'}));
  expect(info).toEqual({text:'Edited source',style:'Title',bold:true});expect(await readFile(path)).toEqual(original);
  expect((await documents.downloadNative(thread,doc.id,0)).bytes).toEqual(original);
  documents=new UwDocuments({directory:join(home,'private'),python});expect(await documents.saveContent(thread,doc.id,request)).toEqual(saved);
  await expect(documents.saveContent(thread,doc.id,{...request,requestId:randomUUID()})).rejects.toMatchObject({status:409});
  const dispatch=await documents.buildDispatch(thread,doc.id,2,{requestId:randomUUID()});expect(dispatch.text).toContain('Word 修改版');
},30000);
it('edits PPT source text and normalized shape position without flattening the slide',async()=>{
  const runtimePython=fixturePython,path=join(home,'slides.pptx');
  execFileSync(runtimePython,['-c',`from pptx import Presentation\nimport sys\nd=Presentation();s=d.slides.add_slide(d.slide_layouts[6]);b=s.shapes.add_textbox(914400,914400,3657600,914400);b.text='Original title';d.save(sys.argv[1])`,path]);
  const doc=await documents.open(thread,path),content=await documents.content(thread,doc.id,0),block=content.sections[0].blocks[0];
  await documents.saveContent(thread,doc.id,{requestId:randomUUID(),revision:0,changes:[{id:block.id,text:'New title\nSecond line',rect:{x:.2,y:.3,width:.5,height:.2}}]});
  const native=await documents.downloadNative(thread,doc.id,1),file=join(home,'changed.pptx');await writeFile(file,native.bytes);
  const info=JSON.parse(execFileSync(runtimePython,['-c',`from pptx import Presentation\nimport json,sys\nd=Presentation(sys.argv[1]);s=d.slides[0].shapes[0];print(json.dumps({'text':s.text,'x':s.left/d.slide_width,'y':s.top/d.slide_height,'w':s.width/d.slide_width,'h':s.height/d.slide_height,'shapeCount':len(d.slides[0].shapes)}))`,file],{encoding:'utf8'}));
  expect(info.text.replace(/\v/g,'\n')).toBe('New title\nSecond line');expect(info).toMatchObject({x:.2,y:.3,w:.5,h:.2,shapeCount:1});
},30000);
it('edits XLSX numeric, text and formula cells while preserving other worksheets and styles',async()=>{
  const runtimePython=fixturePython,path=join(home,'budget.xlsx');
  execFileSync(runtimePython,['-c',`from openpyxl import Workbook\nfrom openpyxl.styles import Font\nimport sys\nd=Workbook();s=d.active;s.title='Budget';s['A1']='Item';s['B2']=2;s['B2'].font=Font(bold=True,color='FF0000');s['C2']='=B2*2';d.create_sheet('Keep')['A1']='Unchanged';d.save(sys.argv[1])`,path]);
  const original=await readFile(path),doc=await documents.open(thread,path);
  expect(doc.originalKind).toBe('xlsx');
  const content=await documents.content(thread,doc.id,0);expect(content.sections.map(section=>section.title)).toEqual(['Budget','Keep']);
  expect(content.sections[0].blocks.find(block=>block.address==='C2')).toMatchObject({text:'=B2*2',valueType:'formula'});
  await documents.saveContent(thread,doc.id,{requestId:randomUUID(),revision:0,changes:[{id:'sheet:1:cell:A1',text:'Costs',valueType:'string'},{id:'sheet:1:cell:B2',text:'7',valueType:'number'},{id:'sheet:1:cell:C2',text:'=B2*3',valueType:'formula'},{id:'sheet:1:cell:D4',text:'Added',valueType:'string'}]});
  const native=await documents.downloadNative(thread,doc.id,1),file=join(home,'changed.xlsx');await writeFile(file,native.bytes);
  const info=JSON.parse(execFileSync(runtimePython,['-c',`from openpyxl import load_workbook\nimport json,sys\nd=load_workbook(sys.argv[1]);s=d['Budget'];print(json.dumps({'a':s['A1'].value,'b':s['B2'].value,'c':s['C2'].value,'d':s['D4'].value,'bold':s['B2'].font.bold,'color':s['B2'].font.color.rgb,'other':d['Keep']['A1'].value,'recalc':d.calculation.fullCalcOnLoad}))`,file],{encoding:'utf8'}));
  expect(info).toEqual({a:'Costs',b:7,c:'=B2*3',d:'Added',bold:true,color:'00FF0000',other:'Unchanged',recalc:true});expect(await readFile(path)).toEqual(original);
  await expect(documents.saveContent(thread,doc.id,{requestId:randomUUID(),revision:1,changes:[{id:'sheet:1:cell:B2',text:'NaN',valueType:'number'}]})).rejects.toMatchObject({status:400});
  expect((await documents.get(thread,doc.id)).revision).toBe(1);
},30000);

it('keeps old PDF revision page bounds correct after native Word repagination shrinks the latest file',async()=>{
  const runtimePython=fixturePython,path=join(home,'reflow.docx');
  execFileSync(runtimePython,['-c',`from docx import Document\nimport sys\nd=Document();d.add_paragraph('Short paragraph');d.save(sys.argv[1])`,path]);
  const doc=await documents.open(thread,path),block=(await documents.content(thread,doc.id,0)).sections[0].blocks[0];
  const longRequest={requestId:randomUUID(),revision:0,changes:[{id:block.id,text:Array.from({length:130},(_,index)=>'Line '+index).join('\n')}]};
  const long=await documents.saveContent(thread,doc.id,longRequest);expect(long.pageCount).toBeGreaterThan(1);
  const oldLast=(await documents.png(thread,doc.id,long.pageCount,1)).bytes;
  const short=await documents.saveContent(thread,doc.id,{requestId:randomUUID(),revision:1,changes:[{id:block.id,text:'Short again'}]});expect(short.pageCount).toBe(1);
  expect((await documents.saveContent(thread,doc.id,longRequest)).pageCount).toBe(long.pageCount);
  expect((await documents.pageSizes(thread,doc.id,1)).pages).toHaveLength(long.pageCount);
  expect((await documents.png(thread,doc.id,long.pageCount,1)).bytes).toEqual(oldLast);
  await expect(documents.png(thread,doc.id,2,2)).rejects.toBeTruthy();
},30000);

it('commits complete XLSX editor files to the original document, rejecting mismatched packages and stale or duplicate writes',async()=>{
 const book=join(home,'original.xlsx'),edited=join(home,'edited.xlsx'),disguised=join(home,'word-with-workbook-part.zip');
 execFileSync(fixturePython,['-c',[
   'from openpyxl import Workbook','from docx import Document','from zipfile import ZipFile','import sys',
   'book=Workbook();sheet=book.active;sheet["A1"]=1;sheet.print_area="A1:D10";book.save(sys.argv[1])',
   'sheet["A1"]=4;sheet["B1"]="=A1*2";book.create_sheet("Notes")["A1"]="Retained";book.save(sys.argv[2])',
   'Document().save(sys.argv[3])',
   'with ZipFile(sys.argv[3],"a") as z: z.writestr("xl/workbook.xml", "<workbook/>")',
 ].join('\n'),book,edited,disguised]);
 const original=await readFile(book),bytes=await readFile(edited),doc=await documents.openBytes(thread,original,'original.xlsx');
 await documents.history(thread,doc.id);
 const request={requestId:randomUUID(),revision:0};
 await expect(documents.saveEditedOfficeFile(other,doc.id,request,bytes)).rejects.toMatchObject({status:404});
 await expect(documents.saveEditedOfficeFile(thread,doc.id,request,await readFile(disguised))).rejects.toMatchObject({status:415});
 await expect(documents.saveNative(thread,doc.id,request,bytes)).rejects.toMatchObject({status:415});
 expect((await documents.get(thread,doc.id)).revision).toBe(0);
 const saved=await documents.saveEditedOfficeFile(thread,doc.id,request,bytes);
 expect(saved).toMatchObject({threadId:thread,id:doc.id,revision:1,originalKind:'xlsx'});
 expect((await documents.downloadNative(thread,doc.id,1)).bytes).toEqual(bytes);
 expect((await documents.downloadNative(thread,doc.id,0)).bytes).toEqual(original);
 const content=await documents.content(thread,doc.id,1);
 expect(content.sections.map(section=>section.title)).toContain('Notes');
 expect(content.sections[0].blocks.find(block=>block.address==='B1')?.text).toBe('=A1*2');
 const restarted=new UwDocuments({directory:join(home,'private'),python});
 try{
   await expect(restarted.saveEditedOfficeFile(thread,doc.id,request,bytes)).resolves.toMatchObject({id:doc.id,revision:1});
   await expect(restarted.saveEditedOfficeFile(thread,doc.id,request,original)).rejects.toMatchObject({status:409});
   await expect(restarted.saveEditedOfficeFile(thread,doc.id,{...request,requestId:randomUUID()},original)).rejects.toMatchObject({status:409});
   expect((await restarted.history(thread,doc.id)).versions.map(version=>version.revision)).toEqual([1,0]);
 }finally{await restarted.close();}
},30000);

it('commits rich DOCX bytes once, retains exact originals, and rejects stale/cross-thread/wrong-format writes',async()=>{
  const path=join(home,'rich.docx'),edited=join(home,'rich-edited.docx');
  execFileSync(fixturePython,['-c',`from docx import Document\nimport sys\nd=Document();d.add_paragraph('Original rich document');t=d.add_table(rows=1,cols=2);t.cell(0,0).text='Keep table';d.save(sys.argv[1]);p=d.paragraphs[0];p.clear();p.add_run('Rich editor change').bold=True;d.save(sys.argv[2])`,path,edited]);
  const original=await readFile(path),bytes=await readFile(edited),doc=await documents.open(thread,path);
  expect(doc.nativeEditing).toBe(true);
  const request={requestId:randomUUID(),revision:0};
  await expect(documents.saveNative(other,doc.id,request,bytes)).rejects.toMatchObject({status:404});
  await expect(documents.saveNative(thread,doc.id,request,Buffer.from('not a zip'))).rejects.toThrow();
  expect((await documents.get(thread,doc.id)).revision).toBe(0);
  const saved=await documents.saveNative(thread,doc.id,request,bytes);
  expect(saved.revision).toBe(1);
  expect((await documents.page(thread,doc.id,1,1)).blocks.map(b=>b.text).join('\n')).toContain('Rich editor change');
  expect((await documents.downloadNative(thread,doc.id,1)).bytes).toEqual(bytes);
  expect((await documents.downloadNative(thread,doc.id,0)).bytes).toEqual(original);
  expect((await documents.downloadOriginal(thread,doc.id)).bytes).toEqual(original);
  expect(await readFile(path)).toEqual(original);
  documents=new UwDocuments({directory:join(home,'private'),python});
  expect(await documents.saveNative(thread,doc.id,request,bytes)).toEqual(saved);
  await expect(documents.saveNative(thread,doc.id,request,original)).rejects.toMatchObject({status:409});
  await expect(documents.saveNative(thread,doc.id,{...request,requestId:randomUUID()},bytes)).rejects.toMatchObject({status:409});
},30000);

it('saves variable-width ink as continuous vector ink and keeps legacy strokes and source bytes',async()=>{
 const original=await readFile(pdf),doc=await documents.open(thread,pdf);expect(doc.inkVersion).toBe(1);
 const saved=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:0,edits:[
  {page:1,type:'ink',color:'#000000',strokeWidth:12,points:[{x:.1,y:.5,width:1},{x:.2,y:.5,width:2},{x:.3,y:.5,width:12},{x:.4,y:.5,width:1}]},
  {page:1,type:'ink',color:'#000000',points:[{x:.1,y:.6},{x:.4,y:.6}]},
  {page:1,type:'ink',color:'#000000',strokeWidth:8,points:[{x:.5,y:.5,width:8},{x:.5,y:.5,width:8}]},
 ]});
 const output=join(home,'ink.pdf');await writeFile(output,(await documents.download(thread,doc.id,saved.revision)).bytes);
 const result=JSON.parse(execFileSync(python,['-c',`import pymupdf,sys,json\nd=pymupdf.open(sys.argv[1]);p=d[0];pix=p.get_pixmap(matrix=pymupdf.Matrix(4,4));\ndef thickness(x,y):\n return sum(1 for yy in range(int((y-10)*4),int((y+10)*4)) if max(pix.pixel(int(x*4),yy)[:3])<100)\nprint(json.dumps({'thin':thickness(120,400),'thick':thickness(180,400),'legacy':thickness(120,480),'dot':thickness(300,400),'solid':all(max(pix.pixel(x*4,400*4)[:3])<100 for x in range(61,240)), 'text':p.get_text(),'images':len(p.get_images())}))`,output],{encoding:'utf8'}));
 expect(result.thick).toBeGreaterThan(result.thin*3);expect(result.legacy).toBeGreaterThanOrEqual(7);expect(result.dot).toBeGreaterThan(25);expect(result.solid).toBe(true);expect(result.text).toContain('Keep this line');expect(result.images).toBe(0);expect(await readFile(pdf)).toEqual(original);
});

import {RemoteReceipts} from '../src/server/remote/receipts.js';
import {createReceiptResultReader} from '../src/server/remote/receipt-results.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {createDocumentHandlers} from '../src/server/remote/documents.js';
import {executableHandlers} from '../src/server/remote/domain.js';
it.each(['path','bytes'] as const)('reads the current %s resolve descriptor after document changes without creating a write receipt',async source=>{
 const bytes=await readFile(pdf),document=source==='path'?await documents.open(thread,pdf):await documents.openBytes(thread,bytes,'uploaded.pdf'),principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};
 const receipts=new RemoteReceipts(join(home,'receipt.sqlite'),{resultReader:createReceiptResultReader({dataDir:home,projectRoot:home,uwDocuments:documents})});
 try{
  const execute=createRemoteDispatcher(executableHandlers(createDocumentHandlers({documents,resolveSource:async()=>({bytes,name:'uploaded.pdf'})})),receipts),call={operation:'documents.postCodexSessionsByThreadIdDocumentsResolve',params:{threadId:thread},query:{},requestId:randomUUID(),body:source==='path'?{path:pdf}:{url:'/api/session-images/synthetic'}},context={accessMode:'public' as const,principal,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
  const first=await execute(call,context);expect(first).toMatchObject({status:200,body:{document:{id:document.id,latestSourceId:document.id,revision:0}}});
  expect(await receipts.lookup(principal,call.requestId)).toMatchObject({status:404,body:{state:'missing'}});expect(await execute(call,context)).toEqual(first);
  await documents.save(thread,document.id,{requestId:randomUUID(),revision:0,edits:[{page:1,type:'rect',rect:{x:.1,y:.1,width:.2,height:.1}}]});
  expect(await receipts.lookup(principal,call.requestId)).toMatchObject({status:404,body:{state:'missing'}});
  expect(await execute(call,context)).toMatchObject({status:200,body:{document:{id:document.id,latestSourceId:document.id,revision:1}}});expect((await documents.get(thread,document.id)).revision).toBe(1);
 }finally{receipts.close();}
});
it('provides only registered request output directories for an agent document dispatch',async()=>{
 const file=join(home,'notes.txt');await writeFile(file,'Original note');const doc=await documents.open(thread,file,undefined,{convertToPages:false});
 const requestId=randomUUID();await documents.buildDispatch(thread,doc.id,0,{requestId,note:'Update this note'});
 const roots=await documents.dispatchDirectories(thread,requestId);expect(roots).toHaveLength(1);expect(roots[0]).toContain(join('.results',thread));expect(roots[0].endsWith(requestId)).toBe(true);
 const crossId=randomUUID(),cross=await documents.buildDispatch(thread,doc.id,0,{requestId:crossId,targetThreadId:other,note:'Work on this copy'});
 expect(cross.documentSource).toEqual({kind:'file',threadId:thread,documentId:doc.id});const [folder]=await documents.fileAssistanceDirectory(thread,doc.id,crossId,other);expect(folder.endsWith(crossId)).toBe(true);
 await expect(documents.fileAssistanceDirectory(thread,doc.id,crossId,thread)).rejects.toMatchObject({status:403});
 await expect(documents.fileAssistanceDirectory(thread,doc.id,requestId,other)).rejects.toMatchObject({status:403});
 await expect(documents.dispatchDirectories(other,requestId)).rejects.toThrow();await expect(documents.dispatchDirectories(thread,randomUUID())).rejects.toThrow();
});

it('exports a styled Excel draft copy without saving the source, then saves identical values and styles as a new revision',async()=>{
 const path=join(home,'styled-source.xlsx'),copy=join(home,'styled-copy.xlsx');
 execFileSync(fixturePython,['-c',`from openpyxl import Workbook\nfrom openpyxl.styles import Font\nimport sys\nw=Workbook();s=w.active;s['A1']=2;s['A1'].font=Font(name='Arial',size=14,bold=True);s['B1']='=A1*2';w.create_sheet('Keep')['A1']='保留';w.save(sys.argv[1])`,path]);
 const original=await readFile(path),doc=await documents.open(thread,path),request={requestId:randomUUID(),revision:0,changes:[{id:'sheet:1:cell:A1',text:'5',valueType:'number' as const,style:{fontColor:'FF0000',fillColor:'FFFF00',numberFormat:'0.00',alignment:'center' as const,wrapText:true}},{id:'sheet:1:cell:B1',text:'=A1*2',valueType:'formula' as const,style:{italic:true}}]};
 const result=await documents.exportOfficeCopy(thread,doc.id,request);await writeFile(copy,result.bytes);
 expect((await documents.get(thread,doc.id)).revision).toBe(0);expect(await readFile(path)).toEqual(original);expect((await documents.downloadNative(thread,doc.id,0)).bytes).toEqual(original);
 const read=(file:string)=>JSON.parse(execFileSync(fixturePython,['-c',`from openpyxl import load_workbook\nimport json,sys\nw=load_workbook(sys.argv[1]);a=w.active['A1'];b=w.active['B1'];print(json.dumps({'a':a.value,'color':a.font.color.rgb,'fill':a.fill.fgColor.rgb,'format':a.number_format,'align':a.alignment.horizontal,'wrap':a.alignment.wrap_text,'bold':a.font.bold,'font':a.font.name,'size':a.font.sz,'b':b.value,'italic':b.font.italic,'keep':w['Keep']['A1'].value}))`,file],{encoding:'utf8'}));
 const expected={a:5,color:'FFFF0000',fill:'FFFFFF00',format:'0.00',align:'center',wrap:true,bold:true,font:'Arial',size:14,b:'=A1*2',italic:true,keep:'保留'};expect(read(copy)).toEqual(expected);
 await documents.saveContent(thread,doc.id,request);const saved=await documents.downloadNative(thread,doc.id,1);await writeFile(copy,saved.bytes);expect(read(copy)).toEqual(expected);expect(await readFile(path)).toEqual(original);
 expect((await documents.content(thread,doc.id,1)).sections[0].blocks.find(b=>b.address==='A1')).toMatchObject({text:'5',style:{bold:true,fontColor:'FF0000',fillColor:'FFFF00',numberFormat:'0.00',alignment:'center',wrapText:true}});
},process.platform==='win32'?120000:30000);

it('binds Magic Space focus to a validated PDF revision, prioritizes its preview and keeps the visible note intact',async()=>{
 const {parseUwDocumentMessage}=await import('../src/shared/uw-document-message');
 execFileSync(python,['-c',`import pymupdf,sys
d=pymupdf.open()
for i in range(3): d.new_page(width=300,height=500).insert_text((40,60),'Page '+str(i+1))
d.save(sys.argv[1])`,pdf]);
 const previews:string[][]=[];
 documents=new UwDocuments({directory:join(await realpath(home),'uw-documents'),python,prepareImages:async paths=>{previews.push(paths.slice());return [randomUUID()];}});
 const doc=await documents.open(thread,pdf);
 expect(doc.focusPageSupported).toBe(true);
 const request={requestId:randomUUID(),note:'总结这一页',focusPage:2};
 await expect(documents.buildDispatch(thread,doc.id,0,{...request,focusPage:4})).rejects.toMatchObject({status:400});
 const first=await documents.buildDispatch(thread,doc.id,0,request);
 expect(first.text).toContain('Magic Space view at send time: revision 0, page 2 of 3.');
 expect(parseUwDocumentMessage(first.text)?.text).toBe(request.note);
 expect(previews[0]).toHaveLength(1);
 expect(await readFile(previews[0][0])).toEqual((await documents.png(thread,doc.id,2,0)).bytes);
 expect(await documents.buildDispatch(thread,doc.id,0,request)).toEqual(first);
 await expect(documents.buildDispatch(thread,doc.id,0,{...request,focusPage:3})).rejects.toMatchObject({status:409});
 expect(previews).toHaveLength(1);
});

it('learns PDF availability from the worker itself, not from the validity of the selected file',async()=>{
 const observed:boolean[]=[];
 const store=new UwDocuments({directory:join(home,'test'),python,onRuntime:(key,ok)=>{if(key==='documents')observed.push(ok);}});
 const missing=new UwDocuments({directory:join(home,'missing'),python:join(home,'absent'),onRuntime:(key,ok)=>{if(key==='documents')observed.push(ok);}});
 try{
  expect(observed).toEqual([]);
  await expect(missing.open(thread,pdf)).rejects.toMatchObject({status:503});
  expect(observed).toEqual([false]);
  const bad=join(home,'bad.pdf');await writeFile(bad,'%PDF-1.4\nnot a pdf');
  await expect(store.open(thread,bad)).rejects.toThrow();
  expect(observed).toEqual([false]);
  await store.open(thread,pdf);
  expect(observed.at(-1)).toBe(true);
 }finally{await store.close();await missing.close();}
});
