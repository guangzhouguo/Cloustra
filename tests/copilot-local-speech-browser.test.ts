import {it,expect} from 'vitest';
import {chromium} from 'playwright-core';
import {createServer} from 'vite';

it('loads the bundled Mandarin model under the workspace script policy and recognizes synthetic silence locally',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'silent'});
 await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),requests:string[]=[];
  await page.route('**/assets/tools/dictation**/*',async route=>{
   requests.push(new URL(route.request().url()).pathname);
   const response=await route.fetch();
   await route.fulfill({response,headers:{...response.headers(),'content-security-policy':"default-src 'self'; script-src 'self'; connect-src 'self'"}});
  });
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/composer-viewport.html');
  const silence=Buffer.alloc(44+32000);
  silence.write('RIFF');silence.writeUInt32LE(silence.length-8,4);silence.write('WAVEfmt ',8);
  silence.writeUInt32LE(16,16);silence.writeUInt16LE(1,20);silence.writeUInt16LE(1,22);
  silence.writeUInt32LE(16000,24);silence.writeUInt32LE(32000,28);silence.writeUInt16LE(2,32);silence.writeUInt16LE(16,34);
  silence.write('data',36);silence.writeUInt32LE(32000,40);
  await page.addScriptTag({type:'module',content:"import {LocalSpeech} from '/src/client/copilot/local-speech.ts';window.LocalSpeech=LocalSpeech;"});
  await page.waitForFunction(()=>!!(window as any).LocalSpeech);
  const result=await page.evaluate(async audio=>{
   const {LocalSpeech}=window as any;
   const speech=new LocalSpeech();
   try{return await speech.transcribe(audio,new AbortController().signal);}
   finally{speech.close();}
  },silence.toString('base64'));
  expect(result).toBe('');
  expect(requests).toEqual(['/assets/tools/dictation-engine/recognizer-0.0.8.js','/assets/tools/dictation/vosk-small-cn-0.22.tgz']);
 }finally{await browser.close();await vite.close();}
},60000);
