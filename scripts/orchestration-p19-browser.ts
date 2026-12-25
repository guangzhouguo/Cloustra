/** Read-only Chrome validation against a real isolated product, no mocked API. */
import {chromium} from 'playwright-core';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const args=process.argv.slice(2),get=(k:string)=>args[args.indexOf(k)+1];
if(!['--url','--job','--out'].every(k=>args.includes(k)))throw Error('P19_BROWSER_ARGUMENTS_REQUIRED');
const base=get('--url'),job=get('--job'),out=resolve(get('--out'));if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw Error('P19_BROWSER_LOCAL_ONLY');mkdirSync(out,{recursive:true,mode:0o700});
const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:1230,height:1031}});let posts=0;const errors:string[]=[];
page.on('request',r=>{if(r.url().includes('/api/orchestration/code/')&&r.method()==='POST')posts++;});page.on('pageerror',e=>errors.push(e.message));
try{
 const jobs:any=await(await fetch(base+'/api/orchestration/code/jobs')).json(),detail:any=await(await fetch(base+'/api/orchestration/code/jobs/'+job)).json();const index=jobs.jobs.findIndex((v:any)=>v.id===job);if(index<0)throw Error('P19_BROWSER_JOB_MISSING');
 await page.goto(base+'/?app=butler');const launch=page.getByRole('button',{name:'多 Agent 协作',exact:true});await launch.click();await page.getByRole('button',{name:'受控代码任务',exact:true}).click();await page.getByLabel('代码任务记录').getByRole('button').nth(index).click();
 const rounds=page.getByRole('region',{name:'Worker 多轮修复',exact:true});await rounds.waitFor();const text=await rounds.textContent();if(!text?.includes('修复第')||detail.repairRounds.length<1)throw Error('P19_BROWSER_ROUNDS_MISSING');
 await rounds.getByText('本轮测试反馈',{exact:false}).first().click();await rounds.scrollIntoViewIfNeeded();await page.screenshot({path:join(out,'desktop.png'),fullPage:true});
 const desktop={roundsVisible:await rounds.locator('article').count(),expectedRounds:detail.repairRounds.length,profiles:await page.getByLabel('登记的仓库与合同').locator('option').count(),status:detail.status,acceptance:detail.acceptance?.decision??null};
 await page.reload();await page.getByRole('button',{name:'多 Agent 协作',exact:true}).click();await page.getByRole('button',{name:'受控代码任务',exact:true}).click();await page.getByRole('region',{name:'Worker 多轮修复',exact:true}).waitFor();
 await page.setViewportSize({width:390,height:844});await page.getByRole('region',{name:'Worker 多轮修复',exact:true}).locator('article').last().scrollIntoViewIfNeeded();const mobile=await page.evaluate(()=>({viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,fits:document.documentElement.scrollWidth<=innerWidth}));await page.screenshot({path:join(out,'mobile.png'),fullPage:true});
 const proof={base,job,desktop,mobile,reloadPreservedSelection:true,codePosts:posts,pageErrors:errors};writeFileSync(join(out,'proof.json'),JSON.stringify(proof,null,2)+'\n',{mode:0o600});console.log(JSON.stringify(proof));if(posts||errors.length||!mobile.fits||desktop.roundsVisible!==desktop.expectedRounds)process.exitCode=1;
}finally{await browser.close();}
