import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {tripDate,tripFields,type BookedTrip} from '../../shared/itinerary';
import {classifyTrip} from '../../shared/trip-history';
import type {ChromeNode} from '../../shared/chrome-browser';

export type CtripRow={order:string;title:string;period:string;status:string;type?:string;web?:boolean};
export type CtripImport={orders:number;items:BookedTrip[];skipped:number};
export const ctripBatchSize=40;
const lines=(value:string)=>value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
const datePattern=/\b(?:19|20)\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?!\d)/g;
const timePattern=/(?:^|[^\d])([01]?\d|2[0-3]):([0-5]\d)(?!\d)/g;
const servicePattern=/(?:^|[\s：:])([A-Z][A-Z\d]|\d[A-Z])\s?(\d{3,4})(?![A-Z\d])/;

export function ctripOrderId(value:string){
  return /^(?:订单(?:号|编号)\s*[:：]?\s*)?([A-Z\d-]*\d[A-Z\d-]*)$/i.exec(value.trim())?.[1]?.toUpperCase();
}
const hash=(value:string)=>bytesToHex(sha256(new TextEncoder().encode(value)));
function segment(id:string,index:number,title:string,period:string,status:string,extra:string,row:CtripRow):BookedTrip|undefined{
  const normalized=period.normalize('NFKC');
  const dates=(normalized.match(datePattern)??[]).map(value=>{
    const [year,month,day]=value.match(/\d+/g)!;
    return [year,month.padStart(2,'0'),day.padStart(2,'0')].join('-');
  });
  const dated=dates.length>0&&dates.length<=2&&dates.every(tripDate)&&(!dates[1]||dates[1]>=dates[0]);
  const times=Array.from(normalized.matchAll(timePattern),m=>m[1].padStart(2,'0')+':'+m[2]);
  const service=servicePattern.exec(normalized);
  const validity=/^有效期/.test(normalized)||(/^使用日期/.test(normalized)&&/险|保障/.test(title));
  const key=hash('ctrip/order/'+id+'/segment/'+index);
  const category=classifyTrip(title,(row.type??'')+' '+normalized,service?.[0]);
  const source=row.web?{webTitle:title.slice(0,320),webPeriod:period.slice(0,320),webStatus:status}:{sourceTitle:title.slice(0,320),sourcePeriod:period.slice(0,320),fileStatus:status};
  const fields:BookedTrip={
    title:title.replace(/\s+[—–-]\s+/g,' → ').trim().slice(0,160),start:dated?dates[0]:'',end:dated?dates[1]??'':'',time:dated?times[0]??'':'',location:'',
    booking:{
      key,status,orderKey:hash('ctrip/order/'+id),...source,
      ...(category!=='未分类'?{category}:{}),
      ...(times[1]?{endTime:times[1]}:{}),
      ...(service?{service:service[1]+service[2]}:{}),
      ...(validity?{validity:true}:{}),
      ...(extra?{extra}:{}),
    },
  };
  return tripFields.safeParse(fields).success?fields:undefined;
}

/** The website and its XLSX use the same order and segment ordering. Never use the booking date as travel. */
export function ctripOrders(rows:CtripRow[]):CtripImport{
  const result:CtripImport={orders:0,items:[],skipped:0},seen=new Map<string,string>();
  for(const row of rows){
    const id=ctripOrderId(row.order);
    if(!id){result.skipped++;continue;}
    const content=JSON.stringify([row.title,row.period,row.status]);
    if(seen.has(id)){
      if(seen.get(id)!==content)throw Error('同一携程订单有不同的记录，请核对来源。');
      continue;
    }
    seen.set(id,content);result.orders++;
    const names=lines(row.title),periods=lines(row.period);
    if(!names.length){result.skipped++;continue;}
    if(!periods.length)periods.push('');
    const ambiguous=names.length<periods.length&&names.length!==1;
    const items=ambiguous?[segment(id,0,names.join('、'),'',row.status,row.period.slice(0,320),row)]:
      periods.map((period,index)=>segment(id,index,names[index]??names[0],period,row.status,
        index===periods.length-1?names.slice(periods.length).join('、').slice(0,320):'',row));
    if(items.some(item=>!item)){result.skipped++;continue;}
    for(const item of items)if(item)result.items.push(item);
  }
  return result;
}

function visible(node:ChromeNode){
  return node.attrs?.hidden===undefined&&node.attrs?.['aria-hidden']!=='true'&&node.style?.display!=='none'&&node.style?.visibility!=='hidden'&&node.style?.visibility!=='collapse';
}
export function ctripPageControls(nodes:ChromeNode[]){
  const unique=(items:ChromeNode[])=>items.length===1?items[0]:undefined;
  const find=(name:string)=>collect(nodes,n=>hasClass(n,name));
  const pager=find('pagination');
  const next=unique(pager.flatMap(n=>collect(n.children??[],s=>hasClass(s,'btn_next')&&nodeText(s).trim()==='下一页')));
  const dialogs=find('modal-wrapper').filter(n=>/下载全部列表/.test(nodeText(n))&&/预订年份/.test(nodeText(n)));
  const modal=unique(dialogs);
  const all=modal&&collect(modal.children??[],n=>hasClass(n,'panel-text')&&nodeText(n).trim()==='全部').length===1;
  const download=all&&modal?unique(collect(modal.children??[],n=>hasClass(n,'download-button')&&nodeText(n).trim()==='下载')):undefined;
  const open=unique(collect(nodes,n=>n.tag==='a'&&nodeText(n).trim()==='下载历史所有订单'));
  const noOrders=collect(nodes,n=>!!n.text&&/^(暂无(?:相关)?订单|没有(?:符合条件的|相关)订单|未查询到相关订单)[。！]?$/.test(n.text.trim())).length>0;
  const page=unique(pager.flatMap(n=>collect(n.children??[],s=>hasClass(s,'active')&&/^\d+$/.test(nodeText(s).trim()))));
  const filter=unique(find('dropdown').flatMap(n=>collect(n.children??[],s=>hasClass(s,'curr'))));
  return {next:next&&!hasClass(next,'disabled')&&next.attrs?.disabled===undefined&&next.attrs?.['aria-disabled']!=='true'?next.id:undefined,
    page:page?Number(nodeText(page)):undefined,filter:filter?nodeText(filter).trim():undefined,
    pagerKnown:!!next,exportLink:open?.id,exportOpen:!!modal,download:download?.id,noOrders};
}
const hasClass=(node:ChromeNode,name:string)=>node.attrs?.class?.split(/\s+/).includes(name)??false;
function collect(nodes:ChromeNode[],match:(node:ChromeNode)=>boolean):ChromeNode[]{
  const found:ChromeNode[]=[];
  for(const node of nodes)if(visible(node)){
    if(match(node))found.push(node);else if(node.children)found.push(...collect(node.children,match));
  }
  return found;
}
function nodeText(node:ChromeNode):string{
  return visible(node)?(node.text??'')+(node.children??[]).map(nodeText).join(''):'';
}
export function ctripPageRows(nodes:ChromeNode[]):CtripRow[]{
  const lists=collect(nodes,n=>hasClass(n,'orders_list'));
  const cards=lists.flatMap(list=>collect(list.children??[],n=>n.tag==='li'&&hasClass(n,'item')));
  return cards.map(card=>{
    const children=card.children??[],header=children.find(n=>n.tag==='h3'&&visible(n));
    const order=header&&/订单(?:号|编号)\s*[:：]\s*([a-z\d-]+)/i.exec(nodeText(header))?.[1]||'';
    const info=collect(children,n=>hasClass(n,'order-info')).flatMap(n=>n.children??[]);
    const titles=collect(info,n=>hasClass(n,'order-item-title')).map(nodeText);
    const periods=collect(info,n=>hasClass(n,'order-item-txt')).map(nodeText)
      .filter(s=>/^(?:出发|出行|入住|使用|乘车|乘机|游玩|用车|取车|有效)(?:日期|时间|期)/.test(s.trim()));
    const status=collect(children,n=>hasClass(n,'order-price-status-title'))[0];
    return {order,title:titles.join('\n'),period:periods.join('\n'),status:status?nodeText(status).trim():'',web:true};
  });
}
