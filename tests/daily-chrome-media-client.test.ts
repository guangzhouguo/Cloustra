import {it,expect} from 'vitest';
import {DailyMediaPlayer} from '../src/client/chrome-browser/media';
it('validates media byte offsets and never treats a partial or replaced asset as a complete local movie',async()=>{
 const fake={controls:false,playsInline:false,src:'',pause(){},load(){},addEventListener(){},removeEventListener(){}} as unknown as HTMLVideoElement;
 const player=new DailyMediaPlayer(fake,{read:async()=>({id:'id',mime:'video/mp4',size:10,offset:4,data:btoa('bad')}),write:async()=>({}),onState(){},onError(){}});
 await expect(player.open({id:'id',kind:'video',title:'clip',time:0,duration:2,paused:true,ready:4,width:320,height:180,resourceId:'asset',mime:'video/mp4',size:10})).rejects.toThrow('视频');player.dispose();
});
it('does not pause the host at local playback end, while an explicit pause still reaches it',async()=>{
 const listeners=new Map<string,()=>void>(),commands:unknown[]=[];
 const fake={ended:false,controls:false,playsInline:false,src:'',pause(){},load(){},removeAttribute(){},addEventListener:(name:string,fn:()=>void)=>listeners.set(name,fn),removeEventListener:(name:string)=>listeners.delete(name)};
 const player=new DailyMediaPlayer(fake as unknown as HTMLVideoElement,{read:async()=>({id:'id',mime:'video/mp4',size:1,offset:0,data:btoa('x')}),write:async command=>{commands.push(command);return {};},onState(){},onError(error){throw error;}});
 try{
  await player.open({id:'id',kind:'video',title:'clip',time:0,duration:2,paused:true,ready:4,width:320,height:180,resourceId:'asset',mime:'video/mp4',size:1});
  fake.ended=true;listeners.get('pause')!();await new Promise(resolve=>setImmediate(resolve));expect(commands).toEqual([]);
  fake.ended=false;listeners.get('pause')!();await new Promise(resolve=>setImmediate(resolve));expect(commands).toEqual([expect.objectContaining({kind:'control',action:{kind:'pause'}})]);
 }finally{player.dispose();}
});
