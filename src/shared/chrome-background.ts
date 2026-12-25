/** Background URLs stay in the source browser; replicas receive document resource IDs only. */
export type ChromeBackgroundSource={url:string}|{css:string};
export type ChromeBackgroundLayer={resourceId:string}|{css:string};
function safeBackgroundCss(value:string){return value.length<=4096&&!/[\\<>\u0000-\u001f]|url\s*\(|expression\s*\(/i.test(value)&&(value==='none'||/^(?:repeating-)?(?:linear|radial|conic)-gradient\([\s\S]*\)$/i.test(value));}
export function parseChromeBackground(value:string,baseUrl:string):ChromeBackgroundSource[]|undefined{
 if(value.length>8192||!value.includes('url('))return;
 const parts:string[]=[];let start=0,depth=0,quote='',escaped=false;
 for(let i=0;i<value.length;i++){const c=value[i];if(escaped){escaped=false;continue;}if(c==='\\'){escaped=true;continue;}if(quote){if(c===quote)quote='';continue;}if(c==='"'||c==="'"){quote=c;continue;}if(c==='(')depth++;else if(c===')')depth--;else if(c===','&&depth===0){parts.push(value.slice(start,i).trim());start=i+1;}if(depth<0||depth>32||parts.length>=8)return;}
 if(depth||quote||escaped)return;parts.push(value.slice(start).trim());
 const sources:ChromeBackgroundSource[]=[];
 for(const part of parts){const match=/^url\(\s*(?:"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'|([^'"()]+))\s*\)$/i.exec(part);
  if(match){try{const raw=(match[1]??match[2]??match[3]).replace(/\\([0-9a-f]{1,6})(?:\s)?|\\([\s\S])/gi,(_s,hex,literal)=>hex?String.fromCodePoint(Math.min(parseInt(hex,16),0x10ffff)):literal),url=new URL(raw,baseUrl);if(!['http:','https:','data:','blob:'].includes(url.protocol)||url.username||url.password)return;sources.push({url:url.href});}catch{return;}}
  else if(safeBackgroundCss(part))sources.push({css:part});else return;
 }return sources;
}
export function projectChromeBackground(sources:ChromeBackgroundSource[],resources:Record<string,string>):ChromeBackgroundLayer[]{return sources.map(source=>'css'in source?source:resources[source.url]?{resourceId:resources[source.url]}:{css:'none'});}
export function validateChromeBackground(value:unknown):ChromeBackgroundLayer[]|undefined{
 if(!Array.isArray(value)||value.length>8)return;
 for(const layer of value){if(!layer||typeof layer!=='object'||Object.keys(layer).length!==1)return;if(typeof layer.resourceId==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(layer.resourceId))continue;if(typeof layer.css==='string'&&safeBackgroundCss(layer.css))continue;return;}
 return value;
}
