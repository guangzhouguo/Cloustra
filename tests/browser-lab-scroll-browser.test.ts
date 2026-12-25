import {afterEach,expect,it} from 'vitest';
import {createBrowserLabFixture,type BrowserLabFixture} from './helpers/browser-lab-fixture';
let fixture:BrowserLabFixture|undefined;afterEach(async()=>{await fixture?.close();fixture=undefined;});
async function start(){return fixture=await createBrowserLabFixture({viewerEngine:'chromium',viewport:{width:430,height:900}});}
it('localScrollDoesNotMoveSource for the root and a nested scroll container',async()=>{
 const f=await start();f.commands.splice(0);await f.surface.locator('#editor').hover();await f.viewer.mouse.wheel(0,200);await f.surface.locator('#nested').evaluate(el=>{el.scrollTop=300;});await f.surface.locator('html').evaluate(el=>{el.ownerDocument.defaultView!.scrollTo(0,600);});await f.viewer.waitForTimeout(1000);
 expect(await f.source.evaluate(()=>scrollY)).toBe(0);expect(await f.source.locator('#nested').evaluate(el=>el.scrollTop)).toBe(0);
 expect(await f.surface.locator('html').evaluate(el=>el.ownerDocument.defaultView!.scrollY)).toBeGreaterThan(300);
 expect(f.commands.filter(msg=>msg.t==='scroll'||msg.t==='ptr'&&msg.kind==='wheel')).toHaveLength(0);
},30_000);
it('clicksCorrectNodeWithDifferentScrollPositions without replaying the business click',async()=>{
 const f=await start();await f.surface.locator('#target').click();await expect.poll(()=>f.source.locator('#result').innerText(),{timeout:2500}).toBe('target');
 expect(await f.source.evaluate(()=>(window as any).clicks)).toEqual(['target']);
},30_000);
it('nestedStickyTargetRemainsCorrect when local container scroll differs',async()=>{
 const f=await start();await f.surface.locator('#nested').evaluate(el=>{el.scrollTop=700;});await f.surface.locator('#nestedTarget').click();await expect.poll(()=>f.source.locator('#result').innerText(),{timeout:2500}).toBe('nestedTarget');
 await f.surface.locator('#stickyButton').click();await expect.poll(()=>f.source.locator('#result').innerText(),{timeout:2500}).toBe('stickyButton');expect(await f.source.evaluate(()=>(window as any).clicks)).toEqual(['nestedTarget','stickyButton']);
},30_000);
it('lazyLoadDoesNotBecomePeriodicScrollSync',async()=>{
 const f=await start();f.commands.splice(0);await f.surface.locator('#lazy').evaluate(el=>{el.scrollTop=180;});
 await expect.poll(()=>f.source.locator('#loaded').innerText(),{timeout:2500}).not.toBe('0');await f.viewer.waitForTimeout(400);
 const count=f.commands.filter(msg=>msg.t==='load-more').length;expect(count).toBeGreaterThan(0);await f.viewer.waitForTimeout(1000);expect(f.commands.filter(msg=>msg.t==='load-more')).toHaveLength(count);expect(f.commands.filter(msg=>msg.t==='scroll')).toHaveLength(0);
},30_000);
it('virtualListRetirementIsExplicit and never falls back to a coordinate click or pixel mode',async()=>{
 const f=fixture=await createBrowserLabFixture({viewerEngine:'chromium',viewport:{width:430,height:900},delayMs:200});
 await f.surface.locator('#retiring-target').scrollIntoViewIfNeeded();const box=await f.surface.locator('#retiring-target').boundingBox();if(!box)throw Error('missing fixture target');
 await f.source.evaluate(()=>(window as any).retire());await f.viewer.mouse.click(box.x+box.width/2,box.y+box.height/2);
 await expect.poll(()=>f.viewer.locator('[data-lab-compat]').innerText(),{timeout:3000}).toMatch(/目标|兼容|虚拟/);expect(await f.source.evaluate(()=>(window as any).clicks)).toEqual([]);expect(f.commands.filter(msg=>msg.t==='mode'&&msg.mode==='px')).toHaveLength(0);
},30_000);
it('sourceScrollDoesNotPullViewerBack after source scrolling and a normal DOM delta',async()=>{
 const f=await start();await f.surface.locator('html').evaluate(el=>{el.ownerDocument.defaultView!.scrollTo(0,600);});await f.viewer.waitForTimeout(300);
 await f.source.evaluate(()=>{scrollTo(0,100);document.getElementById('result')!.textContent='source delta';});await f.viewer.waitForTimeout(1300);
 expect(await f.surface.locator('html').evaluate(el=>el.ownerDocument.defaultView!.scrollY)).toBe(600);
},30_000);
it('resolves a bordered cross-origin frame after independent parent and child scrolling',async()=>{
 const f=fixture=await createBrowserLabFixture({viewerEngine:'chromium',viewport:{width:430,height:900},withCrossFrame:true});
 const child=f.surface.frameLocator('#child-frame');await child.locator('#frameTarget').click({position:{x:2,y:2}});
 await expect.poll(()=>f.source.frameLocator('#child-frame').locator('#frameResult').innerText(),{timeout:3000}).toBe('clicked');
},30_000);
it('refuses a source target occluded after the viewer selected it',async()=>{
 const f=fixture=await createBrowserLabFixture({viewerEngine:'chromium',viewport:{width:430,height:900},delayMs:200});
 await f.surface.locator('#target').scrollIntoViewIfNeeded();const box=await f.surface.locator('#target').boundingBox();if(!box)throw Error('missing fixture target');
 await f.source.evaluate(()=>{const cover=document.createElement('div');Object.assign(cover.style,{position:'fixed',inset:'0',zIndex:'10000',background:'white'});cover.onclick=()=>{(window as any).clicks.push('overlay');};document.body.appendChild(cover);});
 await f.viewer.mouse.click(box.x+box.width/2,box.y+box.height/2);await expect.poll(()=>f.viewer.locator('[data-lab-compat]').innerText(),{timeout:3000}).toContain('遮挡');expect(await f.source.evaluate(()=>(window as any).clicks)).toEqual([]);
},30_000);
