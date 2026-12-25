import {describeSourceFile} from '../remote/source-file.js';
import {createHash,randomUUID} from 'node:crypto';
import {lstatSync,readFileSync,readdirSync,statSync,renameSync,writeFileSync,realpathSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {parse,type DefaultTreeAdapterMap} from 'parse5';
import {z} from 'zod';
import {BrowserNetworkPolicy,getPinnedResponse} from '../browser/network.js';
import type {CollectionSpec,VerifiedCollection,WorkerReport} from '../../shared/codex-team.js';
import {createPrivateDirectory} from '../orchestration/private-storage.js';

type Element=DefaultTreeAdapterMap['element'];
type Node=DefaultTreeAdapterMap['node'];
const selector=z.string().regex(/^(?:[a-z][\w-]{0,40})?(?:\.[\w-]{1,80})?$/).min(1);
const field=z.object({name:z.string().min(1).max(48),selector:selector.optional(),within:selector.optional(),containing:z.string().max(60).optional(),attribute:z.string().regex(/^[\w-]{1,64}$/).optional(),queryParam:z.string().max(64).optional()}).strict();
const dateQuery=z.object({parameter:z.string().regex(/^[\w-]{1,40}$/),start:z.iso.date(),end:z.iso.date()}).strict()
  .refine(v=>v.start<=v.end&&Date.parse(v.end)-Date.parse(v.start)<=6*86400000,'每批最多查询连续 7 个出发日。');
const pageInput=z.object({dateQuery:dateQuery.optional(),url:z.string().url().max(2048),segment:z.string().max(48),row:selector.optional(),fields:z.array(field).min(2).max(12).optional(),excludeText:z.array(z.string().min(1).max(50)).max(4).optional()}).strict();
export const publicPageTool={type:'function',name:'read_public_records',description:'读取公网详情页。首次只给 url、segment 查看 HTML 标签与 class。取数时 row 为记录标签或 .class；fields 的 name 使用计划原名。有图时必须包括 x、y、series 字段，其他字段可省略；来源网址与采集时间由宿主记录。每个字段从该记录内的 selector 取文本或 attribute，可从链接取 queryParam。within 和 containing 可限定舱位等子组。excludeText 过滤共享等标记。样本验证后，dateQuery:{parameter,start,end} 可在同一网址逐日替换日期参数，每批最多7天。主机保存匹配的全部行、来源与时间。',inputSchema:z.toJSONSchema(pageInput)};
interface Capture {url:string;observedAt:string;segment:string;rows:string[][]}
const attr=(e:Element,name:string)=>e.attrs.find(a=>a.name===name)?.value??'';
type Budget={remaining:number};
function spend(budget:Budget){if(--budget.remaining<0)throw Error('页面结构过于复杂，请收窄明细选择范围。');}
function elements(root:Node,budget:Budget):Element[]{
  const found:Element[]=[],stack=[root];
  while(stack.length){
    spend(budget);const node=stack.pop()!;
    if('tagName' in node){if(['style','script','template','noscript'].includes(node.tagName))continue;found.push(node);}
    if('childNodes' in node)for(let i=node.childNodes.length-1;i>=0;i--)stack.push(node.childNodes[i]);
  }
  return found;
}
function content(node:Element,budget:Budget){
  const values:string[]=[],stack:Node[]=[node];
  while(stack.length){
    spend(budget);const n=stack.pop()!;
    if(n.nodeName==='#text'&&'value' in n)values.push(n.value);
    else if('childNodes' in n&&!['script','style','template','noscript'].includes(n.nodeName))for(let i=n.childNodes.length-1;i>=0;i--)stack.push(n.childNodes[i]);
  }
  return values.join(' ').replace(/\s+/g,' ').trim();
}
function matches(el:Element,sel:string){const [tag,cls]=sel.split('.');return (!tag||el.tagName===tag)&&(!cls||attr(el,'class').split(/\s+/).includes(cls));}
export async function readPublicHTML(url:string,signal:AbortSignal){
  const policy=new BrowserNetworkPolicy();
  try{
    for(let i=0;i<5;i++){
      const res=await getPinnedResponse(policy,url,{Accept:'text/html, application/xhtml+xml','Accept-Encoding':'identity'},signal);
      try{
        if([301,302,303,307,308].includes(res.statusCode??0)&&res.headers.location){url=new URL(res.headers.location,url).href;continue;}
        if(res.statusCode!==200||!/^\s*(text\/html|application\/xhtml\+xml)\b/i.test(res.headers['content-type']??''))throw Error('来源未返回可读取的 HTML 明细页。');
        const chunks:Buffer[]=[];let size=0;
        for await(const bytes of res){size+=bytes.length;if(size>2_000_000)throw Error('页面超过 2 MB 采集上限。');chunks.push(bytes);}
        return {url,html:Buffer.concat(chunks).toString('utf8')};
      }finally{res.destroy();}
    }
    throw Error('来源重定向过多。');
  }finally{policy.close();}
}
function dayRange(first:string,last:string){
  const days:string[]=[];
  for(let t=Date.parse(first);t<=Date.parse(last);t+=86400000)days.push(new Date(t).toISOString().slice(0,10));
  return days;
}
export class PublicData {
  constructor(private root:string,private read=readPublicHTML){createPrivateDirectory(root);}
  async capture(id:string,spec:CollectionSpec,raw:unknown,signal:AbortSignal){
    const input=pageInput.parse(raw);
    if(!input.dateQuery)return this.capturePage(id,spec,input,signal);
    if(!input.row)throw Error('请先用单页确定明细取数规则。');
    const batch=input.dateQuery,pages=[];
    for(const date of dayRange(batch.start,batch.end)){
      signal.throwIfAborted();
      const url=new URL(input.url);url.searchParams.set(batch.parameter,date);
      const page=await this.capturePage(id,spec,{...input,dateQuery:undefined,url:url.href},signal,date);
      pages.push({date,url:page.url,count:'count' in page?page.count:0});
    }
    return {pages};
  }
  private async capturePage(id:string,spec:CollectionSpec,input:z.infer<typeof pageInput>,signal:AbortSignal,expectedDate?:string){
    if(!spec.segments.includes(input.segment))throw Error('时间段或分组不在采集计划内。');
    const required=spec.chart?[...new Set(Object.values(spec.chart))]:spec.fields;
    if(Boolean(input.fields)!==Boolean(input.row))throw Error('取数需要同时提供 row 和 fields。');
    if(input.fields){
      const names=input.fields.map(f=>f.name);
      if(new Set(names).size!==names.length||names.some(f=>!spec.fields.includes(f))||required.some(k=>!names.includes(k)))throw Error('请使用计划中的字段名称。需要 '+required.join('、')+'。');
    }
    if(input.fields){
      const rules=input.fields.map(({name,...rule})=>JSON.stringify(rule));
      if(new Set(rules).size!==rules.length)throw Error('不同明细字段不能重复使用同一个提取规则。');
    }
    const {url,html}=await this.read(input.url,signal);
    const budget={remaining:850000};
    const nodes=elements(parse(html),budget);
    if(!input.row){
      const classes=new Map<string,number>();
      for(const n of nodes)for(const c of attr(n,'class').split(/\s+/).filter(Boolean))classes.set(c,(classes.get(c)??0)+1);
      return {url,classes:[...classes].sort((a,b)=>b[1]-a[1]).slice(0,120),preview:(nodes[0]?content(nodes[0],budget):'').slice(0,3500)};
    }
    if(['html','body','main'].includes(input.row))throw Error('请选择明细记录节点，整页不能作为单条样本。');
    const matchesRow=nodes.filter(n=>matches(n,input.row!));
    if(matchesRow.length>2048)throw Error('匹配项过多，请选择更具体的明细行。');
    const dateWindow=spec.windows?.find(w=>w.segment===input.segment);
    const rows:string[][]=[];
    for(const row of matchesRow){
      if(input.excludeText?.some(t=>content(row,budget).includes(t)))continue;
      const children=elements(row,budget);
      const record=spec.fields.map(name=>{
        const f=input.fields!.find(rule=>rule.name===name);if(!f)return '';
        const scope=f.within?children.find(e=>matches(e,f.within!)&&(!f.containing||content(e,budget).includes(f.containing))):row;
        if(!scope)return '';
        const el=f.selector?(scope===row?children:elements(scope,budget)).find(e=>matches(e,f.selector!)):scope;
        if(!el)return '';
        const raw=f.attribute?attr(el,f.attribute):content(el,budget);
        if(f.queryParam){if(!raw)return '';try{return (new URL(raw,url).searchParams.get(f.queryParam)??'').trim();}catch{return '';}}
        return raw.trim();
      });
      if(dateWindow){const date=record[spec.fields.indexOf(dateWindow.field)];if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<dateWindow.start||date>dateWindow.end||(expectedDate&&date!==expectedDate))continue;}
      if(record.every(v=>v.length<=300)&&required.every(k=>record[spec.fields.indexOf(k)].length>0))rows.push(record);
    }
    const observedAt=new Date().toISOString(),capture:Capture={url,observedAt,segment:input.segment,rows};
    const bytes=JSON.stringify(capture);if(Buffer.byteLength(bytes)>512_000)throw Error('明细结果过大，请收窄字段。');
    // Host-owned snapshots stay outside the model's writable working directory.
    signal.throwIfAborted();
    const dir=join(this.root,id);createPrivateDirectory(dir);
    const key=createHash('sha256').update(JSON.stringify([input.segment,url])).digest('hex')+'.json';
    const existing=readdirSync(dir);
    if(existing.length>=100&&!existing.includes(key))throw Error('本次采集已达到 100 个页面的上限。');
    const used=existing.filter(n=>n!==key&&n.endsWith('.json')).reduce((n,file)=>n+statSync(join(dir,file)).size,0);
    if(used+Buffer.byteLength(bytes)>8_000_000)throw Error('本次采集超过 8 MB 明细上限，请收窄字段。');
    const temp=join(dir,randomUUID()+'.tmp');writeFileSync(temp,bytes,{mode:0o600,flag:'wx'});renameSync(temp,join(dir,key));
    return {url,observedAt,matched:matchesRow.length,count:rows.length,fields:spec.fields,sample:rows.slice(0,4)};
  }
  certify(id:string,spec:CollectionSpec,report:WorkerReport,cwd:string):VerifiedCollection{
    const dir=join(this.root,id);
    let names:string[]=[];
    try{names=readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).sort();}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    const pages=names.map(n=>JSON.parse(readFileSync(join(dir,n),'utf8')) as Capture);
    const counts=Object.fromEntries(spec.segments.map(k=>[k,0]));
    for(const p of pages)counts[p.segment]+=p.rows.length;
    if(!Object.values(counts).some(n=>n>0))throw Error('没有已核实的明细样本。请用 read_public_records 打开至少一个明细页，核对行和字段；区分工具故障、仅有摘要和来源确无记录。');
    for(const s of spec.segments)if(!counts[s]&&!report.gaps?.some(g=>g.segment===s))throw Error('请说明缺失分组「'+s+'」的原因，其余分组可以交付。');
    const missingDates:Record<string,string[]>=Object.create(null);
    for(const w of spec.windows??[]){
      const field=spec.fields.indexOf(w.field),seen=new Set(pages.filter(p=>p.segment===w.segment).flatMap(p=>p.rows.map(row=>row[field])));
      const missing=dayRange(w.start,w.end).filter(d=>!seen.has(d));
      if(missing.length){
        missingDates[w.segment]=missing;
        if(!report.gaps?.some(g=>g.segment===w.segment))throw Error(w.segment+' 有 '+missing.length+' 个日期缺少明细，例如 '+missing.slice(0,3).join('、')+'。请继续采集或明确记录缺口。');
      }
    }
    if(report.gaps?.some(g=>!spec.segments.includes(g.segment)))throw Error('缺口分组不属于本次计划。');
    if(process.platform==='win32'){
      // Windows casing and 8.3 aliases are valid; junctions/symlinks are not.
      if(!isAbsolute(cwd)||!statSync(cwd).isDirectory())throw Error('会话产物目录无效。');
      for(let path=resolve(cwd);;path=dirname(path)){
        if(lstatSync(path).isSymbolicLink())throw Error('会话产物目录无效。');
        if(path===dirname(path))break;
      }
    }else if(realpathSync(cwd)!==cwd)throw Error('会话产物目录无效。');
    const svg=spec.chart?lineChart(spec,pages):undefined;
    if(spec.chart&&!svg)throw Error('图表字段含互相冲突的值、没有可绘制的数值或超过图表上限，请修正提取规则后再继续。');
    const base='verified-'+randomUUID(),files=[join(cwd,base+'.csv')];
    const escape=(v:string)=>'"'+(/^[\s]*[=+@\-\t\r]/.test(v)?"'":'')+v.replace(/"/g,'""')+'"';
    const data=[['分组',...spec.fields,'来源','采集时间'],...pages.flatMap(p=>p.rows.map(r=>[p.segment,...r,p.url,p.observedAt]))];
    writeFileSync(files[0],'\uFEFF'+data.map(r=>r.map(escape).join(',')).join('\r\n'),{mode:0o600,flag:'wx'});
    if(svg){const file=join(cwd,base+'.svg');writeFileSync(file,svg,{mode:0o600,flag:'wx'});files.push(file);}
    // Downloads always address the host snapshot, never a later edit in the model workspace.
    for(const file of files)writeFileSync(join(dir,basename(file)),readFileSync(file),{mode:0o600,flag:'wx'});
    const samples=spec.segments.flatMap(segment=>{
      const page=pages.find(p=>p.segment===segment&&p.rows.length);
      return page?page.rows.slice(0,2).map(row=>({segment,url:page.url,observedAt:page.observedAt,values:Object.fromEntries(spec.fields.map((k,i)=>[k,row[i]]))})):[];
    });
    return {counts,files,samples,...Object.keys(missingDates).length?{missingDates}:{}};
  }
  async artifact(id:string,filename:string){
    if(!/^verified-[a-f0-9-]{36}\.(csv|svg)$/.test(filename))throw Error('产物标识无效。');
    const file=await describeSourceFile(join(this.root,id,filename));
    return {...file,mime:'application/octet-stream',disposition:'attachment' as const};
  }
}
const xml=(v:string)=>v.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
function lineChart(spec:CollectionSpec,pages:Capture[]){
  const {x,y,series}=spec.chart!,ix=spec.fields.indexOf(x),iy=spec.fields.indexOf(y),is=spec.fields.indexOf(series);
  const groups=new Map<string,Map<string,number>>(),all=new Map<string,Set<string>>();
  for(const p of pages)for(const row of p.rows){
    const raw=row[iy].replace(/^[¥￥$]\s*/,'').replaceAll(',','');if(!/^-?\d+(\.\d+)?$/.test(raw))return;
    if(!Number.isFinite(Number(raw)))return;
    const key=JSON.stringify([p.segment,row[is]]),points=groups.get(key)??new Map<string,number>(),xs=all.get(p.segment)??new Set<string>();
    if(points.has(row[ix])&&points.get(row[ix])!==Number(raw))return; // Conflicting observations require a model/user-defined aggregation.
    points.set(row[ix],Number(raw));groups.set(key,points);xs.add(row[ix]);all.set(p.segment,xs);
  }
  if(!groups.size||groups.size>120)return;
  if([...groups.values()].reduce((n,p)=>n+p.size,0)>20000)return;
  const panels:string[]=[];
  for(const [key,points] of groups){
    const [segment,name]=JSON.parse(key) as [string,string];
    let xs=[...all.get(segment)!].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
    const window=spec.windows?.find(w=>w.segment===segment&&w.field===x);
    if(window)xs=dayRange(window.start,window.end);
    else if(xs.every(v=>/^\d{4}-\d{2}-\d{2}$/.test(v))&&Date.parse(xs.at(-1)!)-Date.parse(xs[0])<=366*86400000)xs=dayRange(xs[0],xs.at(-1)!);
    const vs=[...points.values()];
    const lo=Math.min(...vs),hi=Math.max(...vs),top=panels.length*160;let line='',marks='';
    xs.forEach((v,i)=>{const n=points.get(v);if(n===undefined){line+=' ';return;}const px=75+590*i/Math.max(1,xs.length-1),py=110-70*(n-lo)/(hi-lo||1);line+=(i===0||!points.has(xs[i-1])?'M':'L')+px.toFixed(1)+' '+py.toFixed(1);marks+='<circle cx="'+px+'" cy="'+py+'" r="2" fill="#196a7b"><title>'+xml(v+' · '+n)+'</title></circle>';});
    panels.push('<g transform="translate(0 '+top+')"><text x="15" y="20">'+xml(segment+' · '+name+'  |  '+y)+'</text><text x="8" y="44">'+hi+'</text><text x="8" y="113">'+lo+'</text><path d="'+line+'" fill="none" stroke="#196a7b" stroke-width="2"/>'+marks+'<text x="75" y="140">'+xml(xs[0])+'</text><text x="665" y="140" text-anchor="end">'+xml(x+' · '+xs.at(-1))+'</text></g>');
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="'+panels.length*160+'" style="background:white" font-family="sans-serif" font-size="13">'+panels.join('')+'</svg>';
}
