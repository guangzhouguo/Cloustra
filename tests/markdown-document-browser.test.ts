import {it,expect} from 'vitest';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {createServer as httpServer} from 'node:http';
import express from 'express';
import {createServer} from 'vite';
import {chromium,webkit,type Page} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';

const thread='11111111-1111-4111-8111-111111111111',initial=String.raw`# 研究说明

中文 **内容**，行内 \(\xi_a\)。

\[\boldsymbol\xi=\sum_a c_a\boldsymbol\xi_a.\]`;
const bytes=Buffer.concat([Buffer.from([255,254]),Buffer.from(initial.replaceAll('\n','\r\n'),'utf16le')]);
async function fixture(engine:'chromium'|'webkit',run:(page:Page,documents:UwDocuments,id:string,source:string)=>Promise<void>,options:{rejectSave?:boolean;large?:boolean;paged?:boolean;text?:Buffer;linkedText?:string}={}){
 const home=await mkdtemp(join(tmpdir(),'markdown-document-')),documents=new UwDocuments({directory:join(home,'docs'),python:'/missing-python'}),source=join(home,'original.md');await writeFile(source,options.linkedText??bytes);
 const managedSource=join(home,'research.md');
 if(options.linkedText)await writeFile(managedSource,options.linkedText);
 const doc=options.linkedText?await documents.open(thread,managedSource):await documents.openBytes(thread,options.text??(options.paged?Buffer.from('# 分段论文\n\n行内 $x^2$。\n\n'+('正文段落。'.repeat(35)+'\n\n').repeat(550)+String.raw`
## 后续公式

$$
\sum_{n=1}^{\infty} n^{-2}=\frac{\pi^2}{6}
$$

文档结束。`):options.large?Buffer.from('# 大文件\n\n行内 $x^2$。\n\n'+'中'.repeat(50000)):bytes),'research.md');
 const app=express();app.use(express.json({limit:'512kb'}));
 if(options.rejectSave)app.post(`/api/uw/codex/sessions/${thread}/documents/${doc.id}/text`,(_req,res)=>res.status(409).json({error:'文件已有新版本'}));
 app.use('/api/uw',uwDocumentRoutes({documents}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 const api=httpServer(app);await new Promise<void>(resolve=>api.listen(0,'127.0.0.1',resolve));
 const vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address() as {port:number}).port}`}},logLevel:'silent'});await vite.listen();
 const browser=engine==='chromium'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch();
 try{const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});page.setDefaultTimeout(6000);await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/markdown-document.html?document=${doc.id}&source=${encodeURIComponent(source)}`);await run(page,documents,doc.id,source);}
 finally{await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(resolve=>api.close(()=>resolve()));await documents.close();await rm(home,{recursive:true,force:true});}
}

it.each(['chromium','webkit'] as const)('loads both linked figures in the M editor and file preview in %s',async engine=>{
 const text='![Figure 1](first.png)\n\nSecond panel\n\n![Figure 2][panel]\n\n[panel]: second.png';
 await fixture(engine,async(page,documents,id,source)=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nEZkAAAAASUVORK5CYII=','base64');
  for(const name of ['first.png','second.png'])await writeFile(join(dirname(source),name),png);
  await expect(documents.markdownImage(thread,id,0,'first.png',true)).rejects.toMatchObject({status:403});
  await expect(documents.markdownImage(thread,id,0,'../first.png',false)).rejects.toMatchObject({status:404});
  for(const [button,scope] of [['打开 MD','.cm-content'],['只读预览','.text-file-preview']] as const){
   await page.getByRole('button',{name:button,exact:true}).click();
   for(const alt of ['Figure 1','Figure 2']){
    const img=page.locator(scope).getByAltText(alt);await img.scrollIntoViewIfNeeded();
    await expect.poll(()=>img.evaluate(node=>(node as HTMLImageElement).naturalWidth)).toBe(1);
   }
   if(button==='打开 MD')await page.reload();
  }
 },{linkedText:text});
},45000);

it.each(['chromium','webkit'] as const)('keeps the document area clear and carries the live Markdown editor out and back in %s',async engine=>fixture(engine,async(page,documents,id)=>{
 await page.getByRole('button',{name:'打开 MD',exact:true}).click();
 const code=page.locator('.cm-content');
 await code.waitFor();
 const frame=page.getByRole('dialog',{name:'Magic Space 文件编辑器'});
 const [frameBox,bodyBox]=await Promise.all([frame.boundingBox(),frame.locator('.cm-scroller').boundingBox()]);
 expect(bodyBox!.height/frameBox!.height).toBeGreaterThan(.8);
 expect(await page.getByRole('textbox',{name:'发给 Codex 的文件说明'}).isVisible()).toBe(false);
 await page.getByRole('button',{name:'文件操作',exact:true}).click();
 await page.getByRole('textbox',{name:'发给 Codex 的文件说明'}).fill('保留发送说明');
 await page.getByRole('button',{name:'文件操作',exact:true}).click();
 await code.press('ControlOrMeta+End');
 await page.keyboard.insertText(' 草稿');
 const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'移动窗口',exact:true}).press('Enter')]);
 const moved=popup.locator('.cm-content');
 await moved.waitFor();
 expect(await moved.innerText()).toContain('草稿');
 expect(await code.count()).toBe(0);
 await moved.press('ControlOrMeta+End');
 await popup.keyboard.insertText(' 外窗');
 await expect.poll(()=>moved.innerText()).toContain('外窗');
 await popup.getByRole('button',{name:'文件操作',exact:true}).click();
 await popup.getByRole('button',{name:'撤销',exact:true}).click();
 expect(await moved.innerText()).not.toContain('外窗');
 await popup.getByRole('button',{name:'重做',exact:true}).click();
 expect(await moved.innerText()).toContain('外窗');
 // Undo and redo leave the file menu open, including its return action.
 await popup.getByRole('button',{name:'返回网页',exact:true}).click();
 await expect.poll(()=>code.innerText()).toContain('外窗');
 expect(await page.getByRole('textbox',{name:'发给 Codex 的文件说明'}).inputValue()).toBe('保留发送说明');
 await page.getByRole('button',{name:'文件操作',exact:true}).click();
 await page.getByRole('button',{name:'保存新版本',exact:true}).click();
 await expect.poll(async()=>(await documents.textContent(thread,id)).text).toBe(initial+' 草稿 外窗');
}),35000);

it.each(['chromium','webkit'] as const)('defaults to editable Markdown body, saves and reopens while preserving source encoding in %s',async engine=>fixture(engine,async(page,documents,id)=>{
 await page.getByRole('button',{name:'打开 MD',exact:true}).click();
 const editor=page.getByRole('region',{name:'文本文件预览与编辑',exact:true}),code=editor.locator('.cm-content');await code.waitFor();
 await expect.poll(()=>editor.locator('.cm-md-math .katex').count()).toBe(2);
 expect(await editor.getByRole('button',{name:'正文',exact:true}).getAttribute('aria-pressed')).toBe('true');
 await editor.getByRole('button',{name:'源码',exact:true}).click();await editor.getByRole('button',{name:'正文',exact:true}).click();
 expect((await documents.get(thread,id)).revision).toBe(0);expect((await documents.textContent(thread,id)).text).toBe(initial);
 await code.press('ControlOrMeta+End');await page.keyboard.insertText('\n新增 **内容**');
 await editor.getByRole('button',{name:'保存新版本',exact:true}).click();await expect.poll(async()=>(await documents.get(thread,id)).revision).toBe(1);
 expect((await documents.textContent(thread,id)).text).toBe(initial+'\n新增 **内容**');
 const saved=(await documents.download(thread,id,1)).bytes;expect(saved.subarray(0,2)).toEqual(Buffer.from([255,254]));expect(saved.subarray(2).toString('utf16le')).toBe((initial+'\n新增 **内容**').replaceAll('\n','\r\n'));
 expect((await documents.downloadOriginal(thread,id)).bytes).toEqual(bytes);
 await editor.getByRole('button',{name:'文件操作',exact:true}).click();
 await editor.getByText('UTF-16LE · 已保存',{exact:true}).waitFor();
 await page.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();await page.getByRole('button',{name:'打开 MD',exact:true}).click();
 await expect.poll(()=>page.locator('.cm-content').innerText()).toContain('新增');
}),30000);

it.each(['chromium','webkit'] as const)('retains a conflicted Markdown draft and removes editing access after revocation in %s',async engine=>fixture(engine,async(page,documents,id)=>{
 await page.getByRole('button',{name:'打开 MD',exact:true}).click();const code=page.locator('.cm-content');await code.waitFor();
 await code.press('ControlOrMeta+End');await page.keyboard.insertText(' 未保存');await page.getByRole('button',{name:'保存新版本',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'文件已有新版本'}).waitFor();expect((await documents.get(thread,id)).revision).toBe(0);
 await page.getByRole('button',{name:'源码',exact:true}).click();expect(await code.innerText()).toContain('未保存');await page.getByRole('button',{name:'下载草稿',exact:true}).waitFor();
 await page.evaluate(()=>window.dispatchEvent(new Event('fixture-revoke-access')));await expect.poll(()=>page.locator('.cm-content[contenteditable=true]').count()).toBe(0);
},{rejectSave:true}),30000);

it.each(['chromium','webkit'] as const)('renders the original MD read-only without adding a file or changing source bytes in %s',async engine=>fixture(engine,async(page,documents,id,source)=>{
 await page.getByRole('button',{name:'只读预览',exact:true}).click();const preview=page.getByLabel('Markdown 预览');await preview.waitFor();
 await expect.poll(()=>preview.locator('.katex').count()).toBe(2);
 expect(await page.locator('.cm-content[contenteditable=true]').count()).toBe(0);expect(await page.getByRole('button',{name:'保存新版本',exact:true}).count()).toBe(0);
 expect((await documents.list(thread)).items.map(item=>item.id)).toEqual([id]);expect(await readFile(source)).toEqual(bytes);
}),30000);

it.each(['chromium','webkit'] as const)('typesets large MD and offers an editable source without modifying it on open in %s',async engine=>fixture(engine,async(page,documents,id)=>{
 await page.getByRole('button',{name:'打开 MD',exact:true}).click();await page.getByRole('region',{name:'Markdown 阅读器',exact:true}).waitFor();
 await expect.poll(()=>page.locator('.katex').count()).toBeGreaterThan(0);
 await page.getByRole('heading',{name:'大文件',exact:true}).waitFor();
 expect(await page.locator('.cm-content[contenteditable=true]').count()).toBe(0);expect(await page.getByRole('button',{name:'保存新版本',exact:true}).count()).toBe(0);
 expect((await documents.get(thread,id)).revision).toBe(0);
},{large:true}),30000);

it.each(['chromium','webkit'] as const)('continues paged Markdown as typeset content without changing the document in %s',async engine=>fixture(engine,async(page,documents,id)=>{
 await page.getByRole('button',{name:'打开 MD',exact:true}).click();const reader=page.getByRole('region',{name:'Markdown 阅读器',exact:true});await reader.waitFor();
 await expect.poll(()=>reader.locator('.katex').count()).toBeGreaterThan(0);
 await reader.getByRole('button',{name:'继续读取',exact:true}).click();
 await expect.poll(()=>reader.getByText('已读取全部',{exact:true}).count()).toBe(1);
 const scroll=reader.getByRole('region',{name:'Markdown 正文',exact:true});await scroll.evaluate(node=>node.scrollTop=node.scrollHeight);
 await expect.poll(()=>reader.getByText('文档结束。',{exact:true}).isVisible()).toBe(true);
 await expect.poll(()=>reader.locator('.katex-display').count()).toBeGreaterThan(0);
 expect(await page.locator('.cm-content[contenteditable=true]').count()).toBe(0);expect((await documents.get(thread,id)).revision).toBe(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 const toolbar=page.getByRole('navigation',{name:'文本查看方式',exact:true});await toolbar.getByRole('button',{name:'源码',exact:true}).click();await page.locator('.cm-content[contenteditable=true]').waitFor();
 await toolbar.getByRole('button',{name:'正文',exact:true}).click();await scroll.waitFor();
},{paged:true}),45000);

it.each(['chromium','webkit'] as const)('edits and saves an entire paged Markdown file without truncating its unloaded tail in %s',async engine=>fixture(engine,async(page,documents,id)=>{
 const original=(await documents.download(thread,id)).bytes.toString('utf8');await page.getByRole('button',{name:'打开 MD',exact:true}).click();
 const editor=page.getByRole('region',{name:'文本文件预览与编辑',exact:true});await editor.getByRole('navigation',{name:'文本查看方式',exact:true}).getByRole('button',{name:'源码',exact:true}).click();
 const code=editor.locator('.cm-content[contenteditable=true]');await code.waitFor();await code.press('ControlOrMeta+End');await page.keyboard.insertText('\n新增完整内容 $a^2$。');
 await editor.getByRole('button',{name:'保存新版本',exact:true}).click();await expect.poll(async()=>(await documents.get(thread,id)).revision,{timeout:15000}).toBe(1);
 expect((await documents.download(thread,id)).bytes.toString('utf8')).toBe(original+'\n新增完整内容 $a^2$。');
 expect((await documents.downloadOriginal(thread,id)).bytes.toString('utf8')).toBe(original);
 await editor.getByRole('region',{name:'Markdown 阅读器',exact:true}).waitFor();
},{paged:true}),45000);

const scrollDocument=process.env.MSPACE_SCROLL_FIXTURE?Buffer.concat([await readFile(process.env.MSPACE_SCROLL_FIXTURE),Buffer.from('\n\n最后一段正文。')]):Buffer.from(Array.from({length:18},(_,i)=>String.raw`## 第 ${i+1} 节

${'中文正文以及行内 $x_i^2$。'.repeat(12)}

$$
\begin{aligned}
a &= \frac{\sum_i x_i}{\sqrt{n}} \\
b &= \int_0^1 x_i^2\,dx \\
c &= \sum_i x_i^2
\end{aligned}
$$

${'公式后段落及后续讨论。'.repeat(9)}

`).join('')+'```json\n{\n  "result": true\n}\n```\n\n最后一段正文。');

it.each(['chromium','webkit'] as const)('keeps the viewport filled while scrolling formula-heavy Markdown in %s',async engine=>fixture(engine,async page=>{
 await page.setViewportSize({width:1260,height:800});
 await page.getByRole('button',{name:'打开 MD',exact:true}).click();
 const scroll=page.locator('.cm-scroller');await scroll.waitFor();
 await page.evaluate(()=>document.fonts.ready);
 const failures=await scroll.evaluate(async element=>{
  const settle=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const problems=[];
  for(let offset=137;offset<element.scrollHeight-element.clientHeight;offset+=137){
   element.scrollTop=offset;await settle();
   const box=element.getBoundingClientRect();
   const blank=Math.max(0,...[...element.querySelectorAll('.cm-gap')].map(gap=>{
    const rect=gap.getBoundingClientRect();return Math.min(box.bottom,rect.bottom)-Math.max(box.top,rect.top);
   }));
   if(blank>40||element.scrollTop<offset-180)problems.push({offset,actual:element.scrollTop,blank});
  }
  return problems.slice(0,5);
 });
 expect(failures).toEqual([]);
 await scroll.evaluate(element=>{element.scrollTop=element.scrollHeight;});
 const tail=scroll.getByText('最后一段正文。',{exact:true});
 await expect.poll(()=>tail.isVisible()).toBe(true);
},{text:scrollDocument}),40000);

const numberedPaper = String.raw`# Numbered equations

A short equation and a longer expression from the same document.

\[
p = K \varepsilon^2 \tag{1.1}
\]

$$
C = \frac{GM}{Rc^2} = 0.1491101220, \qquad E = \frac{GM^2}{R} = 0.2083878729
\quad \text{(energy expressed in the units used throughout this example)} \tag{1.2a}
$$

$$
\begin{align}
a &= 1 \tag{1.3a} \\
b &= 2 \tag{1.3b}
\end{align}
$$

\[
x+y=z
\]

An unnumbered paragraph after the equations.`;

it.each(['chromium','webkit'] as const)('keeps numbered equations legible in the original and the editable Magic Space copy in %s',async engine=>fixture(engine,async(page,documents,id,path)=>{
 await writeFile(path,numberedPaper);
 for(const entry of ['只读预览','打开 MD']){
  await page.getByRole('button',{name:entry,exact:true}).click();
  const blocks=page.locator('.katex-display:has(.tag)');
  await expect.poll(()=>blocks.count()).toBe(3);
  expect(await page.locator('.katex-display:not(:has(.tag))').count()).toBe(1);
  for(const width of [390,1280]){
   await page.setViewportSize({width,height:844});
   await page.evaluate(()=>document.fonts.ready);
   await expect.poll(()=>blocks.evaluateAll(nodes=>nodes.map(node=>{
    const html=node.querySelector<HTMLElement>('.katex-html')!;
    const tag=html.querySelector<HTMLElement>(':scope > .tag')!;
    const rect=html.getBoundingClientRect(),label=tag.getBoundingClientRect();
    const last=html.querySelectorAll('.base');
    const collides=[...last].some(base=>{
     const b=base.getBoundingClientRect(),clip=base.parentElement!.getBoundingClientRect();
     return Math.min(b.right,clip.right)>label.left+1 && Math.max(b.left,clip.left)<label.right-1 && b.bottom>label.top+1 && b.top<label.bottom-1;
    });
    const first=last[0].getBoundingClientRect();
    return {text:tag.textContent?.replaceAll('\u200b',''),inside:label.right<=Math.min(rect.right,innerWidth)+1 && label.left>=rect.left-1,startsInside:first.left>=rect.left-1,collides};
   }))).toEqual(['(1.1)','(1.2a)','(1.3a)(1.3b)'].map(text=>({text,inside:true,startsInside:true,collides:false})));
   if(width===390){
    const long=blocks.nth(1),expression=long.locator('.document-equation-expression');
    const focusTarget=entry==='只读预览'?long:long.locator('..');
    await focusTarget.focus();
    const left=await long.locator('.tag').evaluate(tag=>tag.getBoundingClientRect().left);
    await page.keyboard.press('ArrowRight');
    await expect.poll(()=>expression.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
    expect(await long.locator('.tag').evaluate(tag=>tag.getBoundingClientRect().left)).toBeCloseTo(left,0);
   }
  }
  await page.getByRole('button',{name:entry==='只读预览'?'关闭文件预览':'关闭文件编辑器',exact:true}).first().click();
 }
 expect((await documents.textContent(thread,id)).text).toBe(numberedPaper);
 expect(await readFile(path,'utf8')).toBe(numberedPaper);
},{text:Buffer.from(numberedPaper)}),40000);
