/** A JSON-only dictionary envelope. Kept dependency-free for the website collector bundle. */
export interface ChromeWire {version:1;styles:Record<string,string>[];value:unknown}
export function packChromeWire(value:unknown):ChromeWire{
 const styles:Record<string,string>[]=[],ids=new Map<string,number>(),objects=new WeakMap<object,number>();let count=0;
 const walk=(v:any,depth=0):any=>{if(depth>400||++count>1000000)throw Error('Chrome wire limit');if(!v||typeof v!=='object')return v;if(Array.isArray(v))return v.map(x=>walk(x,depth+1));
  return Object.fromEntries(Object.entries(v).map(([key,item])=>{if(key==='style'&&item&&typeof item==='object'&&!Array.isArray(item)){let id=objects.get(item);if(id===undefined){const encoded=JSON.stringify(item);id=ids.get(encoded);if(id===undefined){id=styles.length;ids.set(encoded,id);styles.push(item as Record<string,string>);}objects.set(item,id);}return [key,id];}return [key,walk(item,depth+1)];}));};
 return {version:1,styles,value:walk(value)};
}
// A generated PNG (such as a sign-in panel) may be the entire background.
// Keep long arbitrary CSS out of the wire. The renderer still runs the CSS
// sanitizer and decodes the image into a locally owned blob under its CSP.
export function inlinePngBackground(name:string,value:string){
 return name==='background-image'&&value.length<=512*1024&&
  /^url\((["']?)data:image\/png;base64,[A-Za-z0-9+/]+={0,2}\1\)$/i.test(value);
}
export function unpackChromeWire<T=unknown>(input:unknown):T{
 const raw=input as ChromeWire;if(!raw||raw.version!==1||!Array.isArray(raw.styles)||raw.styles.length>20000||!Object.hasOwn(raw,'value'))throw Error('Chrome wire version');
 const encoder=new TextEncoder(),sizes:number[]=[],styles=raw.styles.map(style=>{if(!style||typeof style!=='object'||Array.isArray(style))throw Error('Chrome wire style');const entries=Object.entries(style);if(entries.length>128||entries.some(([k,v])=>k.length>100||typeof v!=='string'||(v.length>4096&&!inlinePngBackground(k,v))))throw Error('Chrome wire style');sizes.push(encoder.encode(JSON.stringify(style)).length);return Object.fromEntries(entries);});
 let bytes=0,count=0;const charge=(n:number)=>{bytes+=n;if(bytes>16*1024*1024)throw Error('Chrome wire size limit');};
 const walk=(v:any,depth=0):any=>{if(depth>400||++count>1000000)throw Error('Chrome wire limit');if(!v||typeof v!=='object'){charge(encoder.encode(JSON.stringify(v)).length);return v;}if(Array.isArray(v)){charge(2+Math.max(0,v.length-1));return v.map(x=>walk(x,depth+1));}
  const entries=Object.entries(v);charge(2+Math.max(0,entries.length-1));return Object.fromEntries(entries.map(([key,item])=>{charge(encoder.encode(JSON.stringify(key)).length+1);if(key==='style'&&typeof item!=='string'){if(!Number.isSafeInteger(item)||Number(item)<0||Number(item)>=styles.length)throw Error('Chrome wire style reference');charge(sizes[Number(item)]);return [key,styles[Number(item)]];}return [key,walk(item,depth+1)];}));};
 return walk(raw.value) as T;
}
