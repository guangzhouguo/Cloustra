import {it,expect} from 'vitest';
import {DirectController} from '../src/client/direct-controller';
import {bindDesktopConsoleRoute} from '../src/client/desktop-console-route';
it('does not apply an old desktop response after a newer selection or after disposal',async()=>{
 const controller=new DirectController({scope:'fixture',createPeer:()=>{throw Error('inactive');}});
 let command:any,finish:any;const reports:any[]=[];
 const stop=bindDesktopConsoleRoute(controller,{onSelect:fn=>{command=fn;return()=>{};},report:async value=>{reports.push(value);if(reports.length===1)return new Promise(r=>finish=r);}});
 command({id:2,preference:'direct'});expect(controller.snapshot.preference).toBe('direct');
 finish({id:1,preference:'cloud'});await Promise.resolve();await Promise.resolve();expect(controller.snapshot.preference).toBe('direct');
 expect(reports.some(value=>value.requestId===2)).toBe(true);
 stop();command({id:3,preference:'cloud'});expect(controller.snapshot.preference).toBe('direct');controller.dispose();
});
