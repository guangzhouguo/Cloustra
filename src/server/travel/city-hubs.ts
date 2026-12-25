import {transportName,type cityHubQuery} from '../../shared/trip-stop-city.js';

// These lines only affect the order of actual same-city POIs. No route,
// schedule or fare can be inferred from a line number.
// https://www.qingshan.gov.cn/hdjl/hygq/202404/t20240417_2389853.shtml
// https://www.csrc.gov.cn/sichuan/c104894/c7619301/content.shtml
// https://sthjt.sc.gov.cn/sthjt/uploadfiles/jshp/slgg/201604/W020160413405998915423.pdf
const airportLine=new Map([['WUH','2号线'],['TFU','18号线'],['CTU','10号线']]);
export type Hub={label:string;name:string;lines:string[];rail:boolean};

export function hubLabels(hubs:Hub[],query:NonNullable<ReturnType<typeof cityHubQuery>>){
  const line=query.airport&&airportLine.get(query.airport);
  const rank=(h:Hub)=>line&&h.lines.includes(line)?0:h.rail?1:h.lines.length>1?2:3;
  const options=hubs.filter(h=>h.name!==query.exclude).sort((a,b)=>rank(a)-rank(b));
  // Keep a mainline station and a metro option when both are available.
  const selected=new Map<string,string>();
  for(const h of [options[0],options.find(v=>v.rail),options.find(v=>!v.rail),...options]){
    if(h&&!selected.has(h.name))selected.set(h.name,h.label);
    if(selected.size===3)break;
  }
  return [...selected.values()];
}

export function cityHub(city:string,p:{name?:string;typecode?:string;cityname?:string;adname?:string;address?:string}):Hub|undefined{
  const name=p.name?.normalize('NFKC').trim();
  if(!name||p.cityname!==city&&p.adname!==city||!/^[\p{Script=Han}A-Za-z0-9·() -]{2,50}$/u.test(name)||
    /机场|航站楼|建设中|在建|规划|暂缓|停运|暂停|\d{7}/u.test(name))return;
  const rail=p.typecode==='150200'&&name.endsWith('站');
  if(!rail&&!(p.typecode==='150500'&&name.endsWith('(地铁站)')))return;
  const parts=rail?[]:p.address?.split(/[;；]/u).map(v=>v.trim()).filter(Boolean)??[];
  const lines=parts.filter(v=>!/(?:在建|建设中|规划|停运|暂停)/u.test(v));
  if(parts.length&&!lines.length)return;
  const local=name.startsWith(city)?name.slice(city.length):name;
  const label=name.startsWith(city.slice(0,-1))?name:city+name;
  return {label,name:transportName(local),lines,rail};
}
