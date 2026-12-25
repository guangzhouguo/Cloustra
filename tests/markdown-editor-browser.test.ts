import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,type Page} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

async function fixture(engine:'chromium'|'webkit',run:(page:Page)=>Promise<void>,query=''){
 const cache=await mkdtemp(join(tmpdir(),'markdown-editor-')),vite=await createServer({cacheDir:cache,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=engine==='chromium'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch();
 try{const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});page.setDefaultTimeout(5000);await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/markdown-editor.html${query}`);await page.locator('.cm-content').waitFor();await run(page);}
 finally{await browser.close();await vite.close();await rm(cache,{recursive:true,force:true});}
}
const source=(page:Page)=>page.locator('#source-value').textContent();

it('shows the numbered equation without printing its HTML anchor in the M editor',async()=>fixture('chromium',async page=>{
 const editor=page.locator('.cm-content'),anchor='<span id="eq-1-1"></span>';
 const manuscript=['1. Equation of state','   '+anchor,'$$\np=K \\tag{1.1}\n$$','Literal example: `'+anchor+'`'].join('\n\n');
 await page.getByRole('button',{name:'源码',exact:true}).click();
 await editor.fill(manuscript);
 await page.getByRole('button',{name:'正文',exact:true}).click();
 await expect.poll(()=>editor.locator('.katex-html .tag').innerText()).toContain('(1.1)');
 expect((await editor.innerText()).split(anchor).length-1).toBe(1);
 expect(await source(page)).toBe(manuscript);
 await page.getByRole('button',{name:'源码',exact:true}).click();
 expect((await editor.innerText()).split(anchor).length-1).toBe(2);
}),30000);

it('uses the file preview spacing between consecutive numbered equations in the M editor',async()=>fixture('chromium',async page=>{
 const manuscript=['Intro','<span id="eq-a"></span>','$$\nx=1 \\tag{a}\n$$','<span id="eq-b"></span>','$$\ny=2 \\tag{b}\n$$','Conclusion'].join('\n\n');
 await page.getByRole('button',{name:'源码',exact:true}).click();
 await page.locator('.cm-content').fill(manuscript);
 await page.getByRole('button',{name:'正文',exact:true}).click();
 const spacing=(selector:string)=>page.locator(selector+' .katex-html > .tag').evaluateAll(tags=>tags[1].getBoundingClientRect().top-tags[0].getBoundingClientRect().top);
 await page.locator('.cm-md-math-display .tag').last().waitFor();
 await page.evaluate(()=>document.fonts.ready.then(()=>true));
 expect(Math.abs(await spacing('.cm-content')-await spacing('.text-file-preview'))).toBeLessThan(4);
 expect(await source(page)).toBe(manuscript);
},'?compare'),30000);

it.each([['chromium',390,false],['webkit',390,false],['chromium',1440,true],['webkit',1440,true]] as const)('places mouse edits after block equations in %s at %s px (headings: %s)',async(engine,width,headings)=>fixture(engine,async page=>{
 await page.setViewportSize({width,height:844});
 const editor=page.locator('.cm-content');
 const paragraphs=Array.from({length:18},(_,i)=>(headings?`## Section ${i}\n\n`:'')+String.raw`\[
\frac{\sum_{a=1}^N c_a\boldsymbol\xi_a}{1+x^2}
\]

Paragraph ${i}: select this word.`);
 const initial=['Plain text before the equations.',...paragraphs].join('\n\n');
 await page.getByRole('button',{name:'源码',exact:true}).click();
 await editor.fill(initial);
 await page.getByRole('button',{name:'正文',exact:true}).click();
 const line=editor.getByText('Paragraph 12: select this word.',{exact:true});
 await page.evaluate(()=>document.fonts.ready.then(()=>true));
 await page.evaluate(at=>window.dispatchEvent(new CustomEvent('fixture-scroll-to-markdown',{detail:at})),initial.indexOf('Paragraph 12:'));
 // CodeMirror measures the equations after the virtual line is mounted.
 // Resolve the hit point in the stable line's own coordinates so a subsequent
 // viewport correction can't move the mouse into a different block.
 await line.click({trial:true});
 const point=await line.evaluate(element=>{
  const text=element.firstChild!;
  const range=element.ownerDocument.createRange();
  const offset=text.textContent!.indexOf('select');
  range.setStart(text,offset);range.setEnd(text,offset+1);
  const rect=range.getBoundingClientRect();
  const box=element.getBoundingClientRect();
  return {x:rect.left+rect.width/4-box.left-element.clientLeft,y:(rect.top+rect.bottom)/2-box.top-element.clientTop};
 });
 await line.click({position:point});
 await page.keyboard.insertText('EDIT ');
 await expect.poll(()=>source(page)).toBe(initial.replace('Paragraph 12: select','Paragraph 12: EDIT select'));
}),30000);

it.each(['chromium','webkit'] as const)('edits rendered Markdown and preserves original text, selection and undo across source toggles in %s',async engine=>fixture(engine,async page=>{
 const initial=await source(page),code=page.locator('.cm-content');
 await expect.poll(()=>page.locator('.cm-md-math .katex').count()).toBe(3);
 expect(await page.locator('.cm-md-h1').count()).toBe(1);expect(await page.locator('.cm-md-table-cell').count()).toBe(4);
 expect((await page.locator('.cm-md-table-row').allTextContents()).join('\n')).not.toContain('|');
 expect(await page.locator('img[src*="example.com"]').count()).toBe(0);
 await page.getByRole('button',{name:'源码',exact:true}).click();expect(await source(page)).toBe(initial);
 expect(await code.innerText()).toContain(String.raw`\[\boldsymbol\xi`);
 await code.press('ControlOrMeta+End');await page.keyboard.insertText(' + 新内容');
 await expect.poll(()=>source(page)).toBe(initial+' + 新内容');
 await page.getByRole('button',{name:'正文',exact:true}).click();await code.press('!');
 await expect.poll(()=>source(page)).toBe(initial+' + 新内容!');
 // Native CodeMirror groups adjacent typing; the group must survive a view-mode change.
 await code.press('ControlOrMeta+z');await expect.poll(()=>source(page)).toBe(initial);
 await code.press('ControlOrMeta+Shift+z');await expect.poll(()=>source(page)).toBe(initial+' + 新内容!');
 for(const width of [320,768]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
}),30000);

it.each(['chromium','webkit'] as const)('opens the original TeX on explicit formula selection and keeps read-only math protected in %s',async engine=>fixture(engine,async page=>{
 const initial=await source(page);await page.locator('.cm-md-math').first().click();
 await page.keyboard.insertText('y');
 await expect.poll(()=>source(page)).toBe(initial!.replace(String.raw`\(x^2\)`,String.raw`\(yx^2\)`));
 await page.getByRole('button',{name:'切换只读',exact:true}).click();
 await expect.poll(()=>page.locator('.cm-content').getAttribute('contenteditable')).toBe('false');
 expect(await page.getByRole('button',{name:'编辑数学公式',exact:true}).count()).toBe(0);
 expect(await page.locator('.cm-md-math .katex').count()).toBe(3);
}),30000);

it.each(['chromium','webkit'] as const)('keeps composition text and the focused editor while applying rich decorations in %s',async engine=>fixture(engine,async page=>{
 const initial=await source(page),code=page.locator('.cm-content');await code.press('ControlOrMeta+Home');
 await code.dispatchEvent('compositionstart',{data:''});await page.keyboard.insertText('中文输入');await code.dispatchEvent('compositionend',{data:'中文输入'});
 await expect.poll(()=>source(page)).toBe('中文输入'+initial);
 expect(await code.evaluate(element=>element===element.ownerDocument.activeElement)).toBe(true);
 await page.locator('.cm-md-math').first().click();await page.keyboard.insertText('!');
 await expect.poll(()=>source(page)).toBe('中文输入'+initial!.replace(String.raw`\(x^2\)`,String.raw`\(!x^2\)`));
 await page.getByRole('button',{name:'源码',exact:true}).click();expect(await source(page)).toContain('中文输入');
}),30000);

it.each(['chromium','webkit'] as const)('copies original Markdown across rendered math and contains long or untrusted formulas in %s',async engine=>fixture(engine,async page=>{
 const initial=await source(page),code=page.locator('.cm-content');await code.press('ControlOrMeta+a');
 const copied=await code.evaluate(element=>{const transfer=new DataTransfer();element.dispatchEvent(new ClipboardEvent('copy',{clipboardData:transfer,bubbles:true,cancelable:true}));return transfer.getData('text/plain');});
 expect(copied).toBe(initial);
 const dangerous=String.raw`\[\includegraphics{https://example.com/tracker.png}\]`;
 await code.fill(dangerous+'\n\n\\['+'x+'.repeat(300)+'x\\]\n\n| a | b |\n| --- | --- |\n| | x |');
 await page.getByRole('button',{name:'正文',exact:true}).click();
 await expect.poll(()=>page.locator('.cm-md-math').count()).toBe(2);
 expect(await page.locator('img[src]').count()).toBe(0);
 expect(await page.locator('.cm-md-table-cell').count()).toBe(4);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
}),30000);
