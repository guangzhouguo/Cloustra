import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Request} from 'playwright-core';
import {z} from 'zod';
const a='11111111-1111-4111-8111-111111111111',postal='22222222-2222-4222-8222-222222222222',custom='33333333-3333-4333-8333-333333333333';
const building={name:'本机邮局',kind:'post-office',x:600,y:700};
const initial={version:1,assignments:{[postal]:custom},buildings:{[custom]:building},windows:[a],columns:2,positions:{[a]:{x:8,y:12,width:640,height:600}}};
const oldKind=z.enum(['office','research','school','library','archive']),oldId=z.union([oldKind,z.string().uuid()]);
const oldTown=z.object({revision:z.number(),layout:z.object({version:z.literal(1),assignments:z.record(z.string().uuid(),oldId),buildings:z.record(oldId,z.object({name:z.string(),kind:oldKind,x:z.number(),y:z.number()}).strict()).optional(),windows:z.array(z.string().uuid()),columns:z.number(),positions:z.record(z.string().uuid(),z.object({x:z.number(),y:z.number(),width:z.number(),height:z.number()}).strict())}).strict()}).strict();
const oldRooms=z.object({revision:z.number(),layout:z.record(z.string().uuid(),z.object({building:oldId,x:z.number(),y:z.number()}).strict())}).strict();
let vite:ViteDevServer,browser:Browser,url:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();url=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/town-layout-compat.html`;browser=await chromium.launch({headless:true,channel:'chrome'});},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});
it('negotiates a strict old host once and writes ordinary edits without dropping postal recovery',async()=>{
 const page=await browser.newPage();try{
  await page.addInitScript(({initial,postal,custom})=>{sessionStorage.setItem('butler:office-client','compat-tab');localStorage.setItem('town-compat-fixture',JSON.stringify(initial));localStorage.setItem('town-compat-fixture:pending:compat-tab',JSON.stringify({version:1,legacy:false,patches:[{buildings:initial.buildings,assignments:initial.assignments}]}));localStorage.setItem('town-compat-fixture:rooms:v1',JSON.stringify({[postal]:{building:custom,x:.6,y:900}}));localStorage.setItem('town-compat-fixture:rooms:v1:anchors',JSON.stringify({[custom]:{y:700,members:[postal]}}));localStorage.setItem('town-compat-fixture:rooms:v1:pending:compat-tab',JSON.stringify({[postal]:{building:custom,x:.6,y:900}}));},{initial,postal,custom});
  let town:any={revision:4,layout:{...initial,buildings:{},assignments:{}}},rooms:any={revision:7,layout:{[a]:{building:'office',x:.5,y:0}},anchors:{office:{y:0,members:[a]}}};
  const rejected:string[]=[],writes:string[]=[];
  await page.route('**/api/**',route=>{const req=route.request(),u=new URL(req.url()),room=u.pathname.endsWith('town-room-layout');
   const query=room?z.object({anchors:z.literal('true'),buildings:z.literal('true')}).strict():z.object({buildings:z.literal('true')}).strict();
   if(!query.safeParse(Object.fromEntries(u.searchParams)).success){rejected.push(req.method()+' '+u.pathname);return route.fulfill({status:400,json:{error:'Unrecognized query field'}});}
   if(req.method()==='POST'){const parsed=(room?oldRooms:oldTown).safeParse(req.postDataJSON());if(!parsed.success)return route.fulfill({status:400,json:{error:'Unknown building kind'}});writes.push(u.pathname);if(room)rooms={...parsed.data,revision:rooms.revision+1,anchors:rooms.anchors};else town={...parsed.data,revision:town.revision+1};}
   return route.fulfill({json:room?rooms:town});
  });
  await page.goto(url);await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-town]')!.textContent!).loaded===true,undefined,{timeout:4000});
  await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-rooms]')!.textContent!).postOfficeSupported===false);
  await page.getByRole('button',{name:'修改办公室'}).click();await page.getByRole('button',{name:'移动房间'}).click();
  await expect.poll(()=>town.layout.columns).toBe(3);await expect.poll(()=>rooms.layout[a].y).toBe(120);
  expect(town.layout.windows).toEqual([a]);expect(town.layout.positions[a]).toEqual({x:8,y:12,width:640,height:600});expect(town.layout.buildings[custom]).toBeUndefined();expect(rooms.layout[postal]).toBeUndefined();
  const retained=await page.evaluate(()=>({town:JSON.parse(document.querySelector('[data-town]')!.textContent!),rooms:JSON.parse(document.querySelector('[data-rooms]')!.textContent!),draft:JSON.parse(localStorage.getItem('town-compat-fixture:pending:compat-tab')!),roomDraft:JSON.parse(localStorage.getItem('town-compat-fixture:rooms:v1:pending:compat-tab')!)}));
  expect(retained.town.layout.buildings[custom]).toEqual(building);expect(retained.town.layout.assignments[postal]).toBe(custom);expect(retained.rooms.layout[postal]).toEqual({building:custom,x:.6,y:900});expect(retained.rooms.anchors[custom]).toEqual({y:700,members:[postal]});expect(retained.draft.patches).not.toEqual([]);expect(retained.roomDraft[postal]).toEqual({building:custom,x:.6,y:900});
  expect(rejected.sort()).toEqual(['GET /api/workspace/town-layout','GET /api/workspace/town-layout','GET /api/workspace/town-layout','GET /api/workspace/town-room-layout']);expect(writes.sort()).toEqual(['/api/workspace/town-layout','/api/workspace/town-room-layout']);
 }finally{await page.close();}
},15000);
for(const status of [403,404,503])it(`does not interpret GET ${status} as lack of postal capability`,async()=>{
 const page=await browser.newPage();try{const calls:string[]=[];await page.route('**/api/**',route=>{calls.push(route.request().url());return route.fulfill({status,json:{error:'Unavailable'}});});await Promise.all([page.waitForResponse(r=>r.url().includes('/town-layout?')&&r.status()===status),page.goto(url)]);await page.waitForSelector('[data-town]');expect(JSON.parse(await page.locator('[data-town]').innerText()).loaded).toBe(false);expect(calls.every(path=>path.includes('postOffice=true'))).toBe(true);}finally{await page.close();}
});
for(const failure of ['400','lost'] as const)it(`does not fall back or replay a POST after ${failure}`,async()=>{
 const page=await browser.newPage();try{const writes:string[]=[];await page.route('**/api/**',route=>{const req=route.request(),u=new URL(req.url());if(req.method()==='POST'){writes.push(u.search);return failure==='lost'?route.abort('failed'):route.fulfill({status:400,json:{error:'Rejected write'}});}return route.fulfill({json:u.pathname.endsWith('town-room-layout')?{revision:0,layout:{}}:{revision:0,layout:{...initial,buildings:{},assignments:{}}}});});await page.goto(url);await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-town]')!.textContent!).loaded);const isWrite=(r:Request)=>r.method()==='POST'&&r.url().includes('/town-layout?');const done=failure==='lost'?page.waitForEvent('requestfailed',isWrite):page.waitForEvent('requestfinished',isWrite);await Promise.all([done,page.getByRole('button',{name:'修改办公室'}).click()]);expect(JSON.parse(await page.locator('[data-town]').innerText()).layout.columns).toBe(3);expect(writes).toEqual(['?buildings=true&postOffice=true&marketPosition=true&hiddenBuildings=true']);}finally{await page.close();}
});
