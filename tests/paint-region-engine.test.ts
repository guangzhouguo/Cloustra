import {afterEach,expect,it,vi} from 'vitest';
import {PAINT_ENGINE_URL} from '../src/client/paint-engine';
import {setPaintPanels,regionSelectMode,clearRegionView,readRegionView,configureRegionView,type RegionPreview} from '../src/client/paint-region-engine';
afterEach(()=>vi.unstubAllGlobals());
function fixture(){
 vi.stubGlobal('location',new URL('https://butler.test/'));
 const win={location:new URL('https://butler.test'+PAINT_ENGINE_URL),macButlerRegionVersion:1,Event,Uint8Array,macButlerRegionInput:undefined as {seq:number;json:string}|undefined,macButlerRegionOutput:'',dispatchEvent(){const data=this.macButlerRegionInput!;this.macButlerRegionOutput=JSON.stringify({version:1,seq:data.seq,error:null,marker:'region-1',selection:null,camera:[4096,2048,.1],screen:[0,0,390,700]});}};
 return {win,frame:{contentWindow:win} as unknown as HTMLIFrameElement};
}
it('selects on the same view and uses acknowledged monotonically ordered requests',async()=>{
 const {win,frame}=fixture();await regionSelectMode(frame,'region-1',true);
 expect(JSON.parse(win.macButlerRegionInput!.json)).toEqual({kind:'mode',marker:'region-1',selecting:true});
 expect(readRegionView(frame)?.camera).toEqual([4096,2048,.1]);
 await clearRegionView(frame);expect(win.macButlerRegionInput!.seq).toBe(2);expect(JSON.parse(win.macButlerRegionInput!.json)).toEqual({kind:'clear'});
});
it('never sends overview data to another frame or unsupported editor build',async()=>{
 const {win,frame}=fixture();win.location=new URL('https://other.test'+PAINT_ENGINE_URL);
 await expect(regionSelectMode(frame,'region-1',true)).rejects.toThrow();expect(win.macButlerRegionInput).toBeUndefined();
 win.location=new URL('https://butler.test/other');await expect(clearRegionView(frame)).rejects.toThrow();
 win.location=new URL('https://butler.test'+PAINT_ENGINE_URL);win.macButlerRegionVersion=0;await expect(clearRegionView(frame)).rejects.toThrow();
});
it('uses only the loaded computer release as the embedded editor bridge target',async()=>{
 const {win,frame}=fixture(),base='/computers/11111111-1111-4111-8111-111111111111';
 vi.stubGlobal('window',{location:new URL('https://butler.test'+base+'/')});
 vi.stubGlobal('document',{querySelector:()=>({getAttribute:()=>base+'/_client/guo-one'})});
 win.location=new URL('https://butler.test'+base+'/_client/guo-one'+PAINT_ENGINE_URL);
 await clearRegionView(frame);expect(win.macButlerRegionInput?.seq).toBe(1);
 win.location=new URL('https://butler.test'+base+'/_client/guo-two'+PAINT_ENGINE_URL);
 await expect(clearRegionView(frame)).rejects.toThrow();
});
it('reports a rejected engine transition instead of pretending selection is active',async()=>{
 const {win,frame}=fixture();win.dispatchEvent=function(){this.macButlerRegionOutput=JSON.stringify({version:1,seq:this.macButlerRegionInput!.seq,error:'Canvas has changed'});};
 await expect(regionSelectMode(frame,'stale-region',true)).rejects.toThrow('Canvas has changed');
});

it('maps a reduced canvas and its camera back to original coordinates without shifting the selection',async()=>{
 const {win,frame}=fixture();
 win.dispatchEvent=function(){const data=JSON.parse(this.macButlerRegionInput!.json);this.macButlerRegionOutput=JSON.stringify({version:1,seq:this.macButlerRegionInput!.seq,error:null,marker:data.marker,selection:[300,100,200,150],camera:[512,384,2],screen:[8,12,600,400]});};
 const preview={source:{path:'/image.png'},meta:{name:'image.png',width:4096,height:3072,revision:'a'.repeat(64),overviewUrl:'/preview'},width:512,height:384,rgba:new Uint8Array(512*384*4)} satisfies RegionPreview;
 await configureRegionView(frame,preview,'quarter',[1200,400],false,false,[2048,1536,.5],undefined,.25);
 expect(JSON.parse(win.macButlerRegionInput!.json)).toMatchObject({size:[1024,768],origin:[300,100],camera:[512,384,2]});
 expect(readRegionView(frame)).toMatchObject({selection:[1200,400,800,600],camera:[2048,1536,.5],screen:[8,12,600,400]});
 await configureRegionView(frame,preview,'full',[1200,400],false,false,[2048,1536,.5]);
 expect(JSON.parse(win.macButlerRegionInput!.json)).toMatchObject({size:[4096,3072],origin:[1200,400],camera:[2048,1536,.5]});
 expect(readRegionView(frame)?.camera).toEqual([512,384,2]);
 await configureRegionView(frame,preview,'zoom',[1200,400],false,false,[2048,1536,100],undefined,.25);
 expect(JSON.parse(win.macButlerRegionInput!.json).camera).toEqual([512,384,128]);
});

it('sets panel visibility explicitly and serializes simultaneous view transitions',async()=>{
 const {win,frame}=fixture(),seen:object[]=[];
 win.dispatchEvent=function(){const data=this.macButlerRegionInput!;seen.push(JSON.parse(data.json));setTimeout(()=>{this.macButlerRegionOutput=JSON.stringify({version:1,seq:data.seq,error:null});},10);};
 await Promise.all([setPaintPanels(frame,false),setPaintPanels(frame,false),setPaintPanels(frame,true)]);
 expect(seen).toEqual([{kind:'layout',panels:false},{kind:'layout',panels:false},{kind:'layout',panels:true}]);
});
it('removes the active layered rectangle from its backdrop without changing the cached overview',async()=>{
 const {layeredRegionBackdrop}=await import('../src/client/paint-region-engine');
 const preview:RegionPreview={source:{paintId:'test'},meta:{name:'test',width:100,height:100,revision:'test',overviewUrl:'',layered:true},width:10,height:10,rgba:new Uint8Array(400).fill(150)};
 const masked=layeredRegionBackdrop(preview,{x:20,y:30,width:40,height:20});
 expect(masked.rgba.slice((3*10+2)*4,(3*10+6)*4)).toEqual(new Uint8Array(16));
 expect(masked.rgba.slice(0,4)).toEqual(new Uint8Array(4).fill(150));expect(preview.rgba.every(n=>n===150)).toBe(true);
});
it('selects exactly one native tool and can explicitly request brush presets',async()=>{
 const {selectPaintTool}=await import('../src/client/paint-region-engine'),{frame,win}=fixture();
 await selectPaintTool(frame,'eraser');expect(JSON.parse(win.macButlerRegionInput!.json)).toEqual({kind:'tool',tool:'eraser',settings:false});
 await selectPaintTool(frame,'brush',true);expect(JSON.parse(win.macButlerRegionInput!.json)).toEqual({kind:'tool',tool:'brush',settings:true});
});
it('sets cursor visibility independently of the document and tool selection',async()=>{
 const {setPaintCursor}=await import('../src/client/paint-region-engine'),{frame,win}=fixture();
 await setPaintCursor(frame,false);expect(JSON.parse(win.macButlerRegionInput!.json)).toEqual({kind:'cursor',visible:false});
 await setPaintCursor(frame,true);expect(JSON.parse(win.macButlerRegionInput!.json)).toEqual({kind:'cursor',visible:true});
});
