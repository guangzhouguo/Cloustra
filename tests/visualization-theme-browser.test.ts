import {expect,it} from 'vitest';
import {createServer} from 'node:http';
import {readFileSync,existsSync,mkdirSync} from 'node:fs';
import {chromium,webkit} from 'playwright-core';
import {visualizationAssetHeaders} from '../src/server/visualization-assets';

const runnerPath='/tools/visualization/1/index.html';
const runner=readFileSync(new URL('../public'+runnerPath,import.meta.url),'utf8');
const lucide=readFileSync(new URL('../public/tools/visualization/1/lucide.min.js',import.meta.url),'utf8');
// A generated fragment relies on the preview's shared theme, not a full HTML document.
const diagram=`<div id="diagram"><label class="form-label">场景<select class="form-select"><option>完成一个任务</option></select></label>
<div class="viz-controls"><button class="btn" id="previous" disabled>上一步</button><button class="btn btn-primary" id="play">播放</button><button class="btn" id="next">下一步</button><span id="step">1 / 13</span></div>
<svg viewBox="0 0 620 200" role="img" aria-label="任务流程"><rect id="card" x="10" y="20" width="280" height="160" rx="10" fill="var(--card)" stroke="var(--border)"/>
<text id="label" x="30" y="65" fill="var(--foreground)">你</text><text x="30" y="100" fill="var(--muted-foreground)">目标与答复</text>
<path id="edge" d="M290 100H330" fill="none" stroke="var(--viz-series-1)" stroke-width="2"/>
<rect id="legacy-card" x="330" y="20" width="280" height="160" rx="10" fill="var(--color-background-primary)" stroke="var(--color-border-secondary)"/>
<text id="legacy-label" x="350" y="65" fill="var(--color-text-primary)">控制程序</text><text x="350" y="100" fill="var(--color-text-secondary)">调度、权限、状态</text></svg>
<div class="card">当前上下文 <span class="text-muted">运行态 · 动态输入</span></div><p id="isolation"></p></div>
<script>let step=1;document.getElementById('next').onclick=()=>{document.getElementById('step').textContent=(++step)+' / 13';document.getElementById('previous').disabled=false;};try{parent.document.body.dataset.leak='yes'}catch{document.getElementById('isolation').textContent='已隔离'}</script>`;

for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const){
 it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: generated SVG cards and labels retain distinct theme colors and styled controls`,async()=>{
  const server=createServer((req,res)=>{
   if(req.url===runnerPath){res.writeHead(200,{'Content-Type':'text/html',...visualizationAssetHeaders(runnerPath)!});res.end(runner);}
   else if(req.url==='/tools/visualization/1/lucide.min.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(lucide);}
   else{res.writeHead(200,{'Content-Type':'text/html'});res.end('<iframe title="preview" sandbox="allow-scripts" style="width:100%;height:600px;border:0" src="'+runnerPath+'"></iframe>');}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:{width:760,height:680}});page.setDefaultTimeout(5000);
   await page.goto(`http://127.0.0.1:${(server.address() as {port:number}).port}`);
   await page.locator('iframe').evaluate((iframe,html)=>(iframe as HTMLIFrameElement).contentWindow!.postMessage({type:'butler-visualization-init',id:'theme-test',html},'*'),diagram);
   const frame=page.frameLocator('iframe');await frame.getByText('已隔离').waitFor();
   for(const theme of ['light','dark'] as const){
    await page.emulateMedia({colorScheme:theme});
    const colors=await frame.locator('#diagram').evaluate(root=>{
     const css=(selector:string)=>getComputedStyle(root.querySelector(selector)!);
     return {card:css('#card').fill,label:css('#label').fill,legacyCard:css('#legacy-card').fill,legacyLabel:css('#legacy-label').fill,edge:css('#edge').stroke,buttonRadius:css('#play').borderRadius,buttonFill:css('#play').backgroundColor,buttonText:css('#play').color,selectWidth:root.querySelector('select')!.getBoundingClientRect().width};
    });
    expect(colors.card,'SVG card must not fall back to the same black fill as its text').not.toBe(colors.label);
    expect(colors.legacyCard,'older theme names also need usable surface/text contrast').not.toBe(colors.legacyLabel);
    expect(colors.edge).not.toBe('none');expect(colors.edge).not.toBe('rgb(0, 0, 0)');
    expect(parseFloat(colors.buttonRadius)).toBeGreaterThan(0);expect(colors.buttonFill).not.toBe('rgba(0, 0, 0, 0)');expect(colors.buttonFill).not.toBe(colors.buttonText);
    expect(colors.selectWidth).toBeGreaterThan(400);
    mkdirSync('.local/test-artifacts/visualization-theme',{recursive:true});
    await page.screenshot({path:`.local/test-artifacts/visualization-theme/${name.toLowerCase()}-${theme}.png`});
   }
   await frame.getByRole('button',{name:'下一步',exact:true}).click();expect(await frame.locator('#step').innerText()).toBe('2 / 13');
   expect(await page.locator('body').getAttribute('data-leak')).toBeNull();
  }finally{await browser.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
 },30000);
}
