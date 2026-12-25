import {airportMatch} from '../../shared/trip-airports';
import {ticketMode,type TripMode,type TripPlan} from '../../shared/trip-plan';
import {intercityModes,localModes,type ModePreferences} from '../../shared/trip-preferences';
import type {ServiceOffer} from '../../shared/trip-services';

type Vehicle=typeof intercityModes[number]|typeof localModes[number];
const city=new Set<TripMode>(intercityModes),local=new Set<TripMode>(localModes);
const transit=new Set<TripMode>(['地铁','公交','机场巴士']);
function samePlace(a:string,b:string){
  if(a.trim()===b.trim())return true;
  const cityName=(v:string)=>airportMatch(v)?.city??airportMatch(v.replace(/(?:东|南|西|北)?站$/u,''))?.city;
  const first=cityName(a);
  return !!first&&cityName(b)===first;
}
// A return must end at home (or the first departure hub). Use the longest
// stop, then a repeated interchange, before falling back to the midpoint.
function returnStart(p:TripPlan){
  const {legs,origin}=p;
  const segments=legs.flatMap((l,i)=>ticketMode(l.mode)?[i]:[]);
  const begin=segments[0]??0,end=segments.at(-1)??legs.length-1;
  if(end<=begin||!(samePlace(origin,legs.at(-1)!.to)||samePlace(begin?legs[begin-1].to:origin,legs[end].to)))return legs.length;
  let longest=0,pivot=-1;
  for(let i=begin;i<end;i++){
    const l=legs[i],minutes=l.mode==='住宿'?Math.max(480,l.stay):l.stay;
    if(minutes>=60&&minutes>=longest){pivot=i;longest=minutes;}
  }
  if(pivot>=0)return pivot+1;
  return segments.length?segments[Math.ceil(segments.length/2)]:Math.ceil(legs.length/2);
}
export function rulesFor(p:TripPlan,i:number):ModePreferences{
  const pref=p.preferences;
  return pref?.inbound&&i>=returnStart(p)?pref.inbound:pref??{};
}
export function allowed(mode:TripMode,rules:ModePreferences){
  const group=city.has(mode)?city:local.has(mode)?local:undefined;
  if(!group)return true;
  const restricted=rules.only?.filter(m=>group.has(m));
  return !rules.excluded?.includes(mode as Vehicle)&&(!restricted?.length||restricted.includes(mode as Vehicle));
}
function actualMode(mode:TripMode,offer?:ServiceOffer){
  if(mode==='火车'&&offer&&/^[GDC]\d/.test(offer.number))return '高铁';
  return mode;
}
export function permittedOffer(plan:TripPlan,i:number,offer:ServiceOffer){
  const l=plan.legs[i],pref=plan.preferences;
  if(!pref)return true;
  if(l.mode==='飞机'){
    if(pref.redEyeAvoid&&offer.depart<'06:00')return false;
    if(pref.direct&&(offer.number.includes('+')||offer.via&&!/^(直飞|直达|不经停)$/.test(offer.via)))return false;
  }
  return allowed(actualMode(l.mode,offer),rulesFor(plan,i));
}
export function preferenceConflict(p:TripPlan):string|undefined{
  const pref=p.preferences;
  if(!pref)return;
  const back=pref.direct||pref.inbound?returnStart(p):p.legs.length;
  let rides=0;
  for(const [i,l] of p.legs.entries()){
    if(i===back)rides=0;
    const rules=i>=back&&pref.inbound?pref.inbound:pref;
    const mode=actualMode(l.mode,l.ticket?.offer);
    const blocked=(l.transfer?.modes?.length?l.transfer.modes:[mode]).find(m=>!allowed(m,rules));
    const label='第 '+(i+1)+' 段';
    if(blocked)return label+'使用了'+blocked+'，与'+(i>=back?'返程':'出行')+'方式限制冲突。';
    if(pref.direct&&ticketMode(mode)&&++rides>1)return label+'需要中转，与城际直达限制冲突。';
    if(mode==='飞机'&&pref.redEyeAvoid&&l.at&&l.at.slice(11)<'06:00')return label+'凌晨起飞，与避开红眼航班的要求冲突。';
    if(mode==='飞机'&&pref.direct&&l.ticket&&!permittedOffer(p,i,l.ticket.offer))return label+'含经停或中转。';
    if((mode==='步行'&&pref.maxWalk===0)||(l.transfer?.maxWalkMeters??0)>(rules.excluded?.includes('步行')?0:pref.maxWalk??Infinity))return label+'超过单段步行上限。';
    if((l.transfer?.changes??0)>(pref.maxTransfers??Infinity))return label+'超过公交换乘次数上限。';
  }
}
export function preferenceNotes(p:TripPlan){
  const pref=p.preferences;
  if(!pref)return [];
  const notes:string[]=[];
  if(pref.maxWalk!==undefined&&p.legs.some(l=>l.mode==='步行'||transit.has(l.mode)&&l.transfer?.maxWalkMeters===undefined))
    notes.push('部分路段缺少步行距离，暂不能确认步行上限。');
  if(pref.maxTransfers!==undefined&&p.legs.some(l=>transit.has(l.mode)&&l.transfer?.changes===undefined))
    notes.push('部分公交接驳的换乘次数待核实。');
  if(pref.largeBags&&p.legs.some(l=>l.mode==='打车'))notes.push('携带 '+pref.largeBags+' 件大行李，请核实后备厢空间，必要时增加车辆。');
  return notes;
}
// A soft preference has one vote per leg, even on a combined bus/metro ride.
export function preferencePenalty(p:TripPlan){
  let missed=0,eligible=0;
  for(const [i,l] of p.legs.entries()){
    const preferred=rulesFor(p,i).preferred;
    const mode=actualMode(l.mode,l.ticket?.offer);
    const group=city.has(mode)?city:local.has(mode)?local:undefined;
    if(!group||!preferred?.some(m=>group.has(m)))continue;
    eligible++;
    if(!(l.transfer?.modes?.length?l.transfer.modes:[mode]).some(m=>preferred.includes(m as Vehicle)))missed++;
  }
  return eligible?missed/eligible:0;
}
