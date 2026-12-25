import type {ServiceOffer} from './trip-services.js';

// This is the existing persisted via format. Share the writer and reader so
// old plans and paired clients can use the same verified connection details.
export function connectionLabel(hub:string,minutes:number,overnight:boolean,change:boolean){
  const duration=(minutes>=60?Math.floor(minutes/60)+'小时':'')+(minutes%60?minutes%60+'分':'');
  return '经 '+hub+' 转机 · 停留 '+duration+(overnight?' · 隔夜':'')+(change?' · 换航站楼':'');
}

export function connectionStop(o:ServiceOffer,travel:number|null){
  if(!o.via||!o.number.includes(' + ')||!['飞猪','TourMind'].includes(o.source)||!travel)return;
  const m=/^经 ([A-Z]{3}) 转机 · 停留 (?:(\d{1,3})小时)?(?:(\d{1,2})分)?( · 隔夜)?( · 换航站楼)?$/u.exec(o.via);
  if(!m||Number(m[3]??0)>=60)return;
  const minutes=Number(m[2]??0)*60+Number(m[3]??0);
  const overnight=!!m[4],change=!!m[5],hub=m[1];
  if(minutes<=0||minutes>=travel||connectionLabel(hub,minutes,overnight,change)!==o.via)return;
  return {hub,minutes,overnight,change};
}
