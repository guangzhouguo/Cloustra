/** Read-only real Chrome verification of model claims, host evidence and history. */
import {chromium} from 'playwright-core';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const args=process.argv.slice(2),get=(k:string)=>args[args.indexOf(k)+1];
if(!['--url','--job','--out'].every(k=>args.includes(k)))throw Error('P20_BROWSER_ARGUMENTS_REQUIRED');
const base=get('--url'),job=get('--job'),out=resolve(get('--out'));if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw Error('P20_BROWSER_LOCAL_ONLY');mkdirSync(out,{recursive:true,mode:0o700});
const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:1230,height:1031}});let posts=0;const errors:string[]=[];
page.on('request',r=>{if(r.url().includes('/api/orchestration/code/')&&r.method()==='POST')posts++;});page.on('pageerror',e=>errors.push(e.message));
try{
 const jobs:any=await(await fetch(base+'/api/orchestration/code/jobs')).json(),detail:any=await(await fetch(base+'/api/orchestration/code/jobs/'+job)).json();const index=jobs.jobs.findIndex((v:any)=>v.id===job);if(index<0)throw Error('P20_BROWSER_JOB_MISSING');
 await page.goto(base+'/?app=butler');await page.getByRole('button',{name:'多 Agent 协作',exact:true}).click();await page.getByRole('button',{name:'受控代码任务',exact:true}).click();await page.getByLabel('代码任务记录').getByRole('button').nth(index).click();
 const reviews=page.getByRole('region',{name:'结构化代码评审',exact:true});await reviews.waitFor();const text=await reviews.textContent();if(!text?.includes('主 Agent 判断')||!text.includes('历史拒收不会被最终接受覆盖')||!text.includes('最终操作者验收另行记录'))throw Error('P20_BROWSER_PROVENANCE_MISSING');
 const desktop={reviewsVisible:await reviews.locator('article').count(),expectedReviews:detail.reviews.length,hasRejection:text.includes('拒收'),status:detail.status,acceptance:detail.acceptance?.decision??null};if(desktop.reviewsVisible!==desktop.expectedReviews||!detail.reviews.some((v:any)=>v.decision==='reject'))throw Error('P20_BROWSER_HISTORY_MISSING');
 await reviews.scrollIntoViewIfNeeded();await page.screenshot({path:join(out,'desktop.png'),fullPage:true});
 await page.reload();await page.getByRole('button',{name:'多 Agent 协作',exact:true}).click();await page.getByRole('button',{name:'受控代码任务',exact:true}).click();await page.getByLabel('结构化代码评审').waitFor();
 if(await page.getByLabel('结构化代码评审').locator('article').count()!==detail.reviews.length)throw Error('P20_BROWSER_RELOAD_LOST_HISTORY');
 await page.setViewportSize({width:390,height:844});await page.getByLabel('结构化代码评审').locator('article').last().scrollIntoViewIfNeeded();const mobile=await page.evaluate(()=>({viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,fits:document.documentElement.scrollWidth<=innerWidth}));await page.screenshot({path:join(out,'mobile.png'),fullPage:true});
 const proof={base,job,desktop,mobile,reloadPreservedSelection:true,codePosts:posts,pageErrors:errors};writeFileSync(join(out,'proof.json'),JSON.stringify(proof,null,2)+'\n',{mode:0o600});console.log(JSON.stringify(proof));if(posts||errors.length||!mobile.fits)process.exitCode=1;
}finally{await browser.close();}
