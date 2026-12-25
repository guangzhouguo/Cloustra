import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Page} from 'playwright-core';

let vite:ViteDevServer,base:string;
beforeAll(async()=>{
  vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
  await vite.listen();
  base='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
});
afterAll(async()=>{await vite?.close();});

async function openTown(page:Page,portal:string|null=null){
  const reads:string[]=[],writes:string[]=[];
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    (route.request().method()==='GET'?reads:writes).push(path);
    const value=path==='/api/fuel/portal'?{url:portal}:path==='/api/workspace/directory'
      ?{projects:[],sessions:[],observedAt:'now',sync:{available:true}}:{revision:0,layout:null};
    return route.fulfill({json:value});
  });
  await page.goto(base+'/tests/fixtures/town-workspace.html');
  return {entrance:page.getByRole('button',{name:'进入 LLM额度中心',exact:true}),reads,writes};
}

it('opens the native pool picker on the building click and can return and reopen',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage();
    let opened=0;
    await page.exposeFunction('recordFuelOpen',()=>{opened++;return true;});
    await page.addInitScript(()=>{(window as any).cloustraDesktop={openFuel:(window as any).recordFuelOpen};});
    const {entrance,reads,writes}=await openTown(page);
    await entrance.click();
    await expect.poll(()=>opened,{timeout:2500}).toBe(1);
    await entrance.click();
    await expect.poll(()=>opened).toBe(2);
    expect(reads).not.toContain('/api/apps/codex/account');
    expect(reads).not.toContain('/api/fuel/portal');
    expect(writes).toEqual([]);
  }finally{await browser.close();}
},20000);

it('opens the configured pool URL in the current mobile tab and Back returns to town',async()=>{
  const browser=await webkit.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    const portal='https://fuel.example/social/?device=test-device#fuel';
    await page.route('https://fuel.example/social/**',r=>r.fulfill({contentType:'text/html',body:'<main>选择额度池</main>'}));
    const {entrance,reads,writes}=await openTown(page,portal);
    await entrance.click();
    await page.waitForURL(portal,{timeout:4000});
    await page.goBack();
    await entrance.waitFor();
    expect(page.context().pages()).toHaveLength(1);
    expect(reads.filter(path=>path==='/api/fuel/portal')).toHaveLength(1);
    expect(reads).not.toContain('/api/apps/codex/account');
    expect(writes).toEqual([]);
  }finally{await browser.close();}
},20000);

it('allows another attempt from the map when the pool cannot open',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage();
    const {entrance}=await openTown(page);
    await entrance.click();
    await page.getByRole('alert').filter({hasText:'账号服务'}).waitFor({timeout:3000});
    await page.route('**/api/fuel/portal',r=>r.fulfill({json:{url:'https://fuel.example/social/#fuel'}}));
    await page.route('https://fuel.example/social/',r=>r.fulfill({body:'额度池'}));
    await entrance.click();
    await page.waitForURL('https://fuel.example/social/#fuel',{timeout:4000});
  }finally{await browser.close();}
},20000);
