import {expect,it} from 'vitest';
import {chromium,type Page} from 'playwright-core';
import {createServer} from 'vite';

async function answer(target:Page,sdp:string){
 return target.evaluate(async offer=>{
  const pc=new RTCPeerConnection(),ctx=new AudioContext(),tone=ctx.createOscillator(),dst=ctx.createMediaStreamDestination();
  const gain=ctx.createGain();gain.gain.value=0;tone.connect(gain);gain.connect(dst);tone.start();(window as any).gain=gain;pc.addTrack(dst.stream.getAudioTracks()[0],dst.stream);
  pc.ondatachannel=event=>{(window as any).channel=event.channel;};
  (window as any).peer=pc;
  await pc.setRemoteDescription({type:'offer',sdp:offer});await pc.setLocalDescription(await pc.createAnswer());
  if(pc.iceGatheringState!=='complete')await new Promise<void>(resolve=>pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')resolve();});
  return pc.localDescription!.sdp;
 },sdp);
}
it('exchanges live audio, can be interrupted and muted, and leaves typed text untouched across hangup and late permissions',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']});
 try{
  const page=await browser.newPage(),responder=await browser.newPage(),stops:string[]=[];let starts=0;
  await page.addInitScript(()=>{
   const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
   navigator.mediaDevices.getUserMedia=async constraints=>{
    const capture=await gum(constraints);(window as any).testMic=capture.getAudioTracks()[0];
    if((window as any).holdPermission)await new Promise<void>(resolve=>{(window as any).releasePermission=resolve;});return capture;
   };
  });
  await page.route('**/voice/start',async route=>{
    const body=route.request().postDataJSON();starts++;
    await route.fulfill({json:{callId:body.callId,sdp:await answer(responder,body.sdp)}});
  });
  await page.route('**/voice/stop',route=>{const body=route.request().postDataJSON();stops.push(body.callId);return route.fulfill({json:body});});
  await page.route('**/voice/keepalive',route=>route.fulfill({json:route.request().postDataJSON()}));
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/composer-viewport.html?voice');
  const draft=page.getByLabel('消息草稿'),start=page.getByRole('button',{name:'开始语音聊天'});
  await draft.fill('这份草稿保留');await start.click();
  const dialog=page.getByRole('dialog',{name:'Codex 语音聊天'});
  await expect.poll(()=>dialog.getByRole('button',{name:'静音',exact:true}).isEnabled(),{timeout:18000}).toBe(true);
  await dialog.getByRole('button',{name:'静音',exact:true}).click();
  await expect.poll(()=>responder.evaluate(async()=>{
   const pc=(window as any).peer as RTCPeerConnection;const entries=await pc.getStats();let input=false,output=false;
   entries.forEach(item=>{if(item.type==='inbound-rtp'&&item.bytesReceived>0)input=true;if(item.type==='outbound-rtp'&&item.bytesSent>0)output=true;});return input&&output;
  })).toBe(true);
  const event=(type:string)=>responder.evaluate(t=>(window as any).channel.send(JSON.stringify({type:t})),type);
  // No protocol events are needed to show actual reply audio.
  await responder.evaluate(()=>{(window as any).gain.gain.value=.4;});await dialog.getByText('Codex 正在说话').waitFor();
  await responder.evaluate(()=>{(window as any).gain.gain.value=0;});await dialog.getByText('麦克风已静音').waitFor();
  await dialog.getByRole('button',{name:'取消静音'}).click();
  await event('input_audio_buffer.speech_started');await dialog.getByText('正在听你说').waitFor();
  await dialog.getByRole('button',{name:'静音',exact:true}).click();expect(await page.evaluate(()=>(window as any).testMic.enabled)).toBe(false);
  await dialog.getByRole('button',{name:'取消静音'}).click();expect(await page.evaluate(()=>(window as any).testMic.enabled)).toBe(true);
  await dialog.getByRole('button',{name:'结束语音聊天'}).click();await expect.poll(()=>stops.length).toBe(1);
  expect(await page.evaluate(()=>(window as any).testMic.readyState)).toBe('ended');expect(await draft.inputValue()).toBe('这份草稿保留');
  await page.evaluate(()=>{(window as any).holdPermission=true;});await start.click();await page.waitForFunction(()=>!!(window as any).releasePermission);
  await page.evaluate(()=>window.dispatchEvent(new Event('cloustra-android-back',{cancelable:true})));await dialog.waitFor({state:'hidden'});
  await page.evaluate(()=>(window as any).releasePermission());await expect.poll(()=>page.evaluate(()=>(window as any).testMic.readyState)).toBe('ended');
  expect(starts).toBe(1);expect(await draft.inputValue()).toBe('这份草稿保留');
 }finally{await browser.close();await vite.close();}
},45000);
