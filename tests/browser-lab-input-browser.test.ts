import {afterEach,expect,it} from 'vitest';
import {createBrowserLabFixture,type BrowserLabFixture} from './helpers/browser-lab-fixture';
let f:BrowserLabFixture|undefined;afterEach(async()=>{await f?.close();f=undefined;});
async function start(delayMs=1500){return f=await createBrowserLabFixture({viewerEngine:'chromium',viewport:{width:430,height:900},delayMs});}
it('localTextDoesNotWaitForSource',async()=>{
 const f=await start(),field=f.surface.locator('#editor'),started=Date.now();await field.fill('中文新草稿');expect(await field.inputValue()).toBe('中文新草稿');expect(Date.now()-started).toBeLessThan(700);expect(await f.source.locator('#editor').inputValue()).toBe('');
},40_000);
it('flushesFinalTextBeforeSubmit and waits for the current source confirmation',async()=>{
 const f=await start(),field=f.surface.locator('#editor');f.commands.splice(0);await field.fill('最后几个字');await f.surface.locator('#submit').click();await f.viewer.waitForTimeout(1700);
 expect(await f.source.locator('#editor').inputValue()).toBe('最后几个字');expect(await f.source.locator('#submitted').innerText()).toBe('');expect(f.commands.filter(msg=>msg.t==='ptr'&&msg.kind==='down')).toHaveLength(0);
 await expect.poll(()=>f.source.locator('#submitted').innerText(),{timeout:7000}).toMatch(/^最后几个字\|/);expect(await f.source.evaluate(()=>(window as any).submissions)).toEqual(['最后几个字']);
},40_000);
it('preservesBoldAndEmojiInContentEditable using the local selection',async()=>{
 const f=await start(300),rich=f.surface.locator('#rich');await rich.click();await rich.evaluate(el=>{const text=el.querySelector('b')!.firstChild!;const range=el.ownerDocument.createRange();range.setStart(text,4);range.collapse(true);const selection=el.ownerDocument.getSelection()!;selection.removeAllRanges();selection.addRange(range);});
 await f.viewer.keyboard.insertText('😀新');expect(await rich.locator('b').innerText()).toBe('Bold😀新');await expect.poll(()=>f.source.locator('#rich b').innerText(),{timeout:4000}).toBe('Bold😀新');expect(await f.source.locator('#rich i').innerText()).toBe('italic');
},40_000);
it('maps new native text nodes in an initially empty rich editor across subsequent edits',async()=>{
 const f=await start(250),rich=f.surface.locator('#emptyRich');await rich.click();await f.viewer.keyboard.insertText('first 😀');await expect.poll(()=>f.source.locator('#emptyRich').innerText(),{timeout:4000}).toBe('first 😀');await f.viewer.waitForTimeout(500);await f.viewer.keyboard.insertText(' second');
 await expect.poll(()=>f.source.locator('#emptyRich').innerText(),{timeout:4000}).toBe('first 😀 second');expect(await rich.innerText()).toBe('first 😀 second');expect(f.commands.filter(msg=>msg.t==='resync-req')).toHaveLength(0);
},40_000);
it('flushes a rich edit before forwarding Enter to the source website',async()=>{
 const f=await start(500),rich=f.surface.locator('#rich');await rich.click();await f.viewer.keyboard.insertText(' final');await f.viewer.keyboard.press('Enter');
 await expect.poll(()=>f.source.locator('#submitted').innerText(),{timeout:5000}).toContain(' final');expect(await f.source.evaluate(()=>(window as any).submissions)).toHaveLength(1);
},40_000);
it('keeps an unsupported rich editor draft and refuses dependent submission',async()=>{
 const f=await start(250),rich=f.surface.locator('#unsupportedRich');await rich.click();await f.viewer.keyboard.insertText(' local');await f.viewer.waitForTimeout(1000);await f.surface.locator('#submit').click();await f.viewer.waitForTimeout(800);
 expect(await f.source.locator('#unsupportedRich').innerText()).toBe('Token rest');expect(await f.source.evaluate(()=>(window as any).submissions)).toEqual([]);expect(await f.viewer.locator('[data-lab-drafts] textarea').last().inputValue()).toContain('local');
},40_000);
it('pasteAndAutocorrectionUseOneTextLane for native insertion and selection replacement',async()=>{
 const f=await start(300),field=f.surface.locator('#editor');await field.focus();f.commands.splice(0);await f.viewer.keyboard.insertText('pasted text');await f.viewer.keyboard.press('Meta+A');await f.viewer.keyboard.insertText('Corrected 😀');
 expect(await field.inputValue()).toBe('Corrected 😀');await expect.poll(()=>f.source.locator('#editor').inputValue(),{timeout:4000}).toBe('Corrected 😀');expect(f.commands.filter(msg=>msg.t==='text'||msg.t==='key'&&msg.key==='a')).toHaveLength(0);
},40_000);
it('disconnectAndNavigationKeepOrphanDraftReadable without applying it to the new page',async()=>{
 const f=await start(250);await f.disconnect();await expect.poll(()=>f.viewer.locator('#connection-state').getAttribute('data-state')).toBe('closed');await f.surface.locator('#editor').fill('keep this offline draft');
 await f.source.goto(f.source.url()+'?new-document=1');await f.reconnect();await expect.poll(()=>f.viewer.locator('#connection-state').getAttribute('data-state'),{timeout:6000}).toBe('open');await f.viewer.waitForTimeout(1500);
 expect(await f.surface.locator('#editor').inputValue()).toBe('');expect(await f.source.locator('#editor').inputValue()).toBe('');expect(await f.viewer.locator('[data-lab-drafts] textarea').last().inputValue()).toBe('keep this offline draft');expect(f.commands.filter(msg=>msg.t==='value'&&msg.value==='keep this offline draft')).toHaveLength(0);
},40_000);
it('keeps source geometry stable while the local keyboard viewport gets smaller',async()=>{
 const f=await start(500),sourceHeight=await f.source.evaluate(()=>innerHeight),localHeight=await f.surface.locator('html').evaluate(el=>el.ownerDocument.defaultView!.innerHeight);
 await f.surface.locator('#editor').fill('keep typing');await f.viewer.setViewportSize({width:430,height:600});await f.viewer.waitForTimeout(1800);
 expect(await f.source.evaluate(()=>innerHeight)).toBe(sourceHeight);expect(await f.surface.locator('html').evaluate(el=>el.ownerDocument.defaultView!.innerHeight)).toBeLessThan(localHeight);expect(await f.surface.locator('#editor').inputValue()).toBe('keep typing');expect(await f.viewer.locator('[data-lab-drafts]').count()).toBe(0);
},40_000);
it('retains a draft when the source control becomes readonly before delivery',async()=>{
 const f=await start(500);await f.surface.locator('#editor').fill('do not overwrite readonly');await f.source.locator('#editor').evaluate(el=>{(el as HTMLInputElement).readOnly=true;});
 await f.viewer.waitForTimeout(1800);expect(await f.source.locator('#editor').inputValue()).toBe('');expect(await f.viewer.locator('[data-lab-drafts] textarea').last().inputValue()).toBe('do not overwrite readonly');
},40_000);
it('keeps typed passwords local without replay masks or readable orphan copies',async()=>{
 const f=await start(300),field=f.surface.locator('#password');await field.fill('fixture-not-a-real-password');await f.viewer.waitForTimeout(1300);expect(await field.inputValue()).toBe('fixture-not-a-real-password');
 await f.disconnect();await f.viewer.waitForTimeout(100);expect(await f.viewer.locator('[data-lab-drafts]').count()).toBe(0);
},40_000);
it('oldAckNeverReplacesNewDraft while earlier source updates arrive after an idle second',async()=>{
 const f=await start(),field=f.surface.locator('#editor');await field.fill('first');await f.viewer.waitForTimeout(500);await field.fill('first second');
 const first=f.commands.find(message=>message.t==='value')!;expect(first.editSeq).toBeGreaterThan(0);await f.viewer.waitForTimeout(2700);
 f.deliverDown({t:'edit-ack',tab:first.tab,epoch:first.epoch,nodeId:first.nodeId,editSeq:first.editSeq,ok:true,canonicalValue:'first'});await f.viewer.waitForTimeout(50);expect(await field.inputValue()).toBe('first second');expect(await f.viewer.locator('#connection-state').getAttribute('data-state')).toBe('open');
 await expect.poll(()=>f.source.locator('#editor').inputValue(),{timeout:7000}).toBe('first second');
},40_000);
it('longImeCompositionDoesNotTimeoutOrDuplicate',async()=>{
 const f=await start(),field=f.surface.locator('#editor');await field.focus();const cdp=await f.viewer.context().newCDPSession(f.viewer);f.commands.splice(0);
 await cdp.send('Input.imeSetComposition',{text:'中',selectionStart:1,selectionEnd:1});await f.viewer.waitForTimeout(1700);
 expect(await field.inputValue()).toBe('中');expect(f.commands.filter(msg=>msg.t==='value')).toHaveLength(0);
 // CDP insertText emits an untrusted compositionend; a native Tab/blur finalizes
 // this synthetic composition without relaxing the production trust check.
 await cdp.send('Input.imeSetComposition',{text:'中文',selectionStart:2,selectionEnd:2});await cdp.send('Input.insertText',{text:'中文'});await f.viewer.keyboard.press('Tab');await f.viewer.waitForTimeout(100);
 expect(f.commands.filter(msg=>msg.t==='value'&&msg.value==='中文')).toHaveLength(1);await expect.poll(()=>f.source.locator('#editor').inputValue(),{timeout:7000}).toBe('中文');
},40_000);
it('a cancelled rich composition does not block subsequent submission',async()=>{
 const f=await start(100),rich=f.surface.locator('#emptyRich');await rich.focus();const cdp=await f.viewer.context().newCDPSession(f.viewer);
 await cdp.send('Input.imeSetComposition',{text:'中',selectionStart:1,selectionEnd:1});await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});await f.viewer.keyboard.press('Tab');await f.surface.locator('#submit').click();
 await expect.poll(()=>f.source.evaluate(()=>(window as any).submissions.length),{timeout:4000}).toBe(1);expect(await f.source.locator('#emptyRich').textContent()).toBe('');
},40_000);
it('commits a text field on native change without duplicating input',async()=>{
 const f=await start(100);await f.source.evaluate(()=>{(window as any).fieldEvents={input:0,change:0};for(const name of ['input','change'])document.querySelector('#editor')!.addEventListener(name,()=>{(window as any).fieldEvents[name]++;});});
 await f.surface.locator('#editor').fill('committed');await f.viewer.keyboard.press('Tab');await expect.poll(()=>f.source.evaluate(()=>(window as any).fieldEvents),{timeout:4000}).toEqual({input:1,change:1});
},40_000);
it('forwards native select changes through the non-text control lane',async()=>{
 const f=await start(100);await f.source.evaluate(()=>{const el=document.createElement('select');el.id='choice';el.size=2;el.innerHTML='<option>a</option><option>b</option>';document.body.prepend(el);});await f.surface.locator('#choice').click();await f.viewer.keyboard.press('ArrowDown');await f.viewer.keyboard.press('Tab');await expect.poll(()=>f.source.locator('#choice').inputValue(),{timeout:4000}).toBe('b');
},40_000);
it('focuses the confirmed source text field before a locally focused Enter',async()=>{
 const f=await start(100);await f.surface.locator('#editor').fill('keyboard focused');await f.viewer.keyboard.press('Enter');await expect.poll(()=>f.source.evaluate(()=>(window as any).submissions),{timeout:4000}).toEqual(['keyboard focused']);
},40_000);
it('keeps native Tab focus local and forwards the resulting source control without a second text lane',async()=>{
 const f=await start(100);await f.surface.locator('#editor').focus();await f.viewer.keyboard.press('Tab');await expect.poll(()=>f.source.evaluate(()=>document.activeElement?.id),{timeout:4000}).toBe('password');expect(await f.surface.locator('#password').evaluate(el=>el.ownerDocument.activeElement===el)).toBe(true);expect(f.commands.filter(m=>m.t==='key'&&m.key==='Tab')).toEqual([]);
},40_000);
