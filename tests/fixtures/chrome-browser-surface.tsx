import {SurfaceController} from '../../src/client/chrome-browser/surface-frame';
const actions:unknown[]=[],resync:unknown[]=[],zooms:number[]=[];
const surface=new SurfaceController({onZoom:factor=>zooms.push(factor),onAction:action=>{actions.push(action);return (window as any).acceptActions===false?undefined:{leaseId:'current',seq:actions.length};},onResync:()=>resync.push(true)});
void surface.mount(document.querySelector('iframe')!).then(()=>{Object.assign(window,{surface,actions,resync,zooms,ready:true});}).catch(e=>{(window as any).surfaceError=e.message;});
