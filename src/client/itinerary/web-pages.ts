import type {ChromeTabView} from '../../shared/chrome-browser';
import type {TripSource} from '../../shared/itinerary';

export const railwayOrders='https://kyfw.12306.cn/otn/view/train_order.html';
export const ctripOrdersUrl='https://my.ctrip.com/myinfo/all';

function matchesSite(source:TripSource,current:string){
  try{
    const url=new URL(current);
    if(url.username||url.password)return false;
    if(source.id==='ctrip')return url.origin==='https://my.ctrip.com'&&/^\/myinfo\/(?:all|flight|hotel|train|ticket|car|vacation)\/?$/.test(url.pathname);
    if(/(?:^|\.)ctrip\.com$/i.test(url.hostname))return false;
    return source.id==='rail12306'
      ?url.protocol==='https:'&&!url.port&&['www.12306.cn','kyfw.12306.cn'].includes(url.hostname)
      :url.origin===new URL(source.url).origin;
  }catch{return false;}
}
export function canReadTripSite(source:TripSource){return matchesSite(source,source.id==='ctrip'?ctripOrdersUrl:source.url);}
export function tripPageCanImport(source:TripSource,current:string){
  if(!matchesSite(source,current))return false;
  const page=new URL(current);
  return !/(?:login|sign[-_]?in|passport|captcha|verify|oauth|authorize)/i.test(page.pathname+' '+page.hostname);
}
export function railwayTicketPage(current:string){
  const url=new URL(current);
  return url.origin==='https://kyfw.12306.cn'&&/(?:order|personal_travel|(?:passenger|personal|my|self)[_-]?tickets?)/i.test(url.pathname);
}
/** Prefer an order or detail over the source homepage. Ambiguous matches stay a user choice. */
export function tripSourceTabs(source:TripSource,tabs:ChromeTabView[],allCtripOrders=false){
  const owned=tabs.filter(tab=>tab.leaseId&&(!tab.interaction||tab.interaction.isController)&&matchesSite(source,tab.url));
  const readable=owned.filter(tab=>tripPageCanImport(source,tab.url));
  if(source.id==='ctrip'){
    const all=readable.filter(tab=>new URL(tab.url).pathname.replace(/\/$/,'')==='/myinfo/all');
    return all.length||allCtripOrders?all:readable;
  }
  const details=readable.filter(tab=>source.id==='rail12306'?railwayTicketPage(tab.url):new URL(tab.url).pathname!=='/');
  if(details.length)return details;
  const personal=source.id==='rail12306'?readable.filter(tab=>new URL(tab.url).hostname==='kyfw.12306.cn'):[];
  return personal.length?personal:readable.length?readable:owned;
}
export function railwayPageNotice(text:string){
  if(/扫描二维码完成身份核验|扫码完成身份核验/.test(text))return '12306 要求本人使用铁路 12306 App 扫码核验身份。完成后，再点「从当前页提取行程」。';
  const trains=new Set(Array.from(text.matchAll(/(?:^|[^a-z\d])([GDCZTKYSL]\d{1,5})(?![a-z\d])/gi),match=>match[1].toUpperCase()));
  if(trains.size>1)return '这一页有多趟车。请打开其中一条订单详情，再提取该段行程。';
  if(trains.size===1||/车次[\s:：]*\d{3,5}(?!\d)/.test(text))return '';
  if(/您没有未完成的订单/.test(text))return '12306 显示当前没有未完成的订单。查看已购车票，请选择「未出行订单」或「历史订单」。';
  if(/您没有对应的订单|暂无(?:相关)?订单|未查询到.*订单|暂无车票|没有符合.*订单/.test(text))
    return '12306 显示当前查询条件下没有车票。可以调整日期，或切换「未出行订单」「历史订单」「本人车票」后再提取。';
  return '当前页面还没有可识别的车票。请在 12306 显示含车次和乘车日期的订单后再提取。';
}
