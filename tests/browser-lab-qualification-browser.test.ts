import {expect,it} from 'vitest';import {createBrowserLabFixture} from './helpers/browser-lab-fixture';
for(const [name,engine,width,height] of [['iPhone WebKit','webkit',390,844],['iPad WebKit','webkit',820,1180],['Chrome phone viewport','chromium',430,900]] as const){
 it(name+': scrolls locally, types and submits only after acknowledgement',async()=>{const f=await createBrowserLabFixture({viewerEngine:engine,viewport:{width,height},delayMs:150});try{
  const field=f.surface.locator('#editor');await field.fill('fixture native input');expect(await field.inputValue()).toBe('fixture native input');await f.surface.locator('#submit').click();await expect.poll(()=>f.source.evaluate(()=>(window as any).submissions.length),{timeout:5000}).toBe(1);
  await f.surface.locator('body').evaluate(el=>{const doc=el.ownerDocument,img=doc.createElement('img'),script=doc.createElement('script');img.src='data:image/png,broken';img.setAttribute('onerror','top.__labUnsafe=true');script.textContent='top.__labUnsafe=true';doc.body.append(img,script);});await f.viewer.waitForTimeout(100);expect(await f.viewer.evaluate(()=>(window as any).__labUnsafe)).toBeUndefined();
  const before=await f.source.evaluate(()=>scrollY);await f.surface.locator('body').evaluate(()=>scrollTo(0,700));await f.viewer.waitForTimeout(300);expect(await f.source.evaluate(()=>scrollY)).toBe(before);expect(f.commands.filter(m=>m.t==='scroll'||m.t==='wheel')).toEqual([]);
  await f.disconnect();await f.viewer.waitForTimeout(100);await f.reconnect();await f.viewer.waitForTimeout(1800);expect(await f.source.evaluate(()=>(window as any).submissions.length)).toBe(1);
 }finally{await f.close();}},30_000);
}
