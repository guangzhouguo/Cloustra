import {SurfaceController} from '../../src/client/chrome-browser/surface-frame';
const requested:string[]=[],resync:unknown[]=[];const surface=new SurfaceController({onAction:()=>undefined,onResource:id=>requested.push(id),onResync:()=>resync.push(true)});
void surface.mount(document.querySelector('iframe')!).then(()=>Object.assign(window,{surface,requested,resync,ready:true}));
