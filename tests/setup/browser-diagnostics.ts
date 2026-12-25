import {afterAll,beforeEach,type TestContext} from 'vitest';
import {chromium,type Browser,type BrowserContext} from 'playwright-core';
import {mkdir,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

// This setup runs only in the serial browser project. Each worker instruments
// its own Playwright launches, including BrowserEngine's persistent contexts.
const worker=process.env.VITEST_WORKER_ID??'unknown';
const directory=resolve(process.env.BUTLER_TEST_ARTIFACTS??'.local/test-artifacts','browser',`${worker}-${randomUUID()}`);
type Trace={context:BrowserContext;owner?:string;chunk:boolean;closed:boolean;files:string[];errors:string[]};
const contexts=new Map<BrowserContext,Trace>(),browsers=new Set<Browser>();
let current:TestContext|undefined;
const launch=chromium.launch.bind(chromium),persistent=chromium.launchPersistentContext.bind(chromium);
const title=(task:TestContext['task'])=>{const names=[task.name];let suite=task.suite;while(suite){names.unshift(suite.name);suite=suite.suite;}return names.join(' > ');};
async function stopChunk(trace:Trace,save:boolean){
 if(!trace.chunk)return;
 trace.chunk=false;
 const path=save?join(directory,`${trace.owner??'suite'}-${randomUUID()}.zip`):undefined;
 try{await trace.context.tracing.stopChunk(path?{path}:undefined);if(path)trace.files.push(path);}
 catch(error){trace.errors.push(String(error));}
}
async function instrumentContext(context:BrowserContext,engine=false){
 if(contexts.has(context))return context;
 await mkdir(directory,{recursive:true});
 const trace:Trace={context,owner:current?.task.id,chunk:true,closed:false,files:[],errors:[]};
 await context.tracing.start({screenshots:!engine,snapshots:!engine,title:current?title(current.task):'suite setup'});
 contexts.set(context,trace);
 context.on('close',()=>{trace.closed=true;});
 if(context.browser()&&!browsers.has(context.browser()!))instrumentBrowser(context.browser()!);
 const close=context.close.bind(context);
 context.close=async(...args)=>{await stopChunk(trace,true);try{return await close(...args);}finally{trace.closed=true;}};
 return context;
}
function instrumentBrowser(browser:Browser){
 browsers.add(browser);
 const newContext=browser.newContext.bind(browser),newPage=browser.newPage.bind(browser),close=browser.close.bind(browser);
 browser.newContext=async(...args)=>instrumentContext(await newContext(...args));
 browser.newPage=async(...args)=>{const page=await newPage(...args);await instrumentContext(page.context());return page;};
 browser.close=async(...args)=>{
  // Close owned contexts before the process so pending routes and streams are released.
  for(const trace of contexts.values())if(trace.context.browser()===browser&&!trace.closed)await trace.context.close();
  try{return await close(...args);}finally{browsers.delete(browser);for(const trace of contexts.values())if(trace.context.browser()===browser)trace.closed=true;}
 };
 return browser;
}
chromium.launch=async(...args)=>instrumentBrowser(await launch(...args));
chromium.launchPersistentContext=async(...args)=>instrumentContext(await persistent(...args),true);

beforeEach(async context=>{
 current=context;
 for(const trace of contexts.values())if(!trace.closed){
  await stopChunk(trace,false);trace.owner=context.task.id;
  await trace.context.tracing.startChunk({title:title(context.task)});trace.chunk=true;
 }
 context.onTestFinished(async finished=>{
  const failed=finished.task.result?.state==='fail',traces:string[]=[],traceErrors:string[]=[];
  for(const [context,trace] of contexts)if(trace.owner===finished.task.id){
   if(!trace.closed)await stopChunk(trace,failed);
   if(failed){traces.push(...trace.files);traceErrors.push(...trace.errors);}
   else await Promise.all(trace.files.map(path=>rm(path,{force:true})));
   trace.files=[];trace.errors=[];if(trace.closed)contexts.delete(context);
  }
  if(failed){
   await mkdir(directory,{recursive:true});
   const path=join(directory,`${finished.task.id}.json`);
   await writeFile(path,JSON.stringify({test:title(finished.task),file:finished.task.file.filepath,worker,pid:process.pid,errors:finished.task.result?.errors,traces,traceErrors},null,2));
   console.error(`Browser failure diagnostics: ${path}`);
  }
  current=undefined;
 });
});

afterAll(async()=>{
 // Close only resources launched by this worker, even after failed test setup.
 await Promise.all([...browsers].map(browser=>browser.close()));
 for(const trace of contexts.values())if(!trace.closed)await trace.context.close();
 chromium.launch=launch;chromium.launchPersistentContext=persistent;
},60000);
