import {Server,type AddressInfo} from 'node:net';
import {vi} from 'vitest';

/** Keep the real gateway protocol on loopback while isolating the OS test port.
 * The public Host/Origin boundary stays unchanged. Never bind or contact the
 * developer's live gateway at 4383 from a fixture. */
export function isolateBrowserLabPort(onPort:(port:number)=>void){
 const listen=Server.prototype.listen;
 const spy=vi.spyOn(Server.prototype,'listen').mockImplementation(function(this:Server,...args:any[]){
  if(args[0]===4383&&args[1]==='127.0.0.1'){
   args[0]=0;this.once('listening',()=>onPort((this.address() as AddressInfo).port));
  }
  return (listen as (...args:any[])=>Server).apply(this,args);
 });
 return ()=>spy.mockRestore();
}
