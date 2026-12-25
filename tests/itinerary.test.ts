import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {readTripText} from '../src/client/itinerary/import';
import {ctripOrders,ctripPageRows} from '../src/client/itinerary/ctrip-orders';
import {railwayPageNotice,tripPageCanImport,tripSourceTabs} from '../src/client/itinerary/web-pages';
import type {ChromeNode,ChromeTabView} from '../src/shared/chrome-browser';
import {tripSources,tripWebsite,tripFields,type Itinerary} from '../src/shared/itinerary';
import {ItineraryStore,itineraryHandlers} from '../src/server/itinerary';
import type {RemoteContext} from '../src/server/remote/types';
import {isAllowedPublicRequest} from '../src/server/public-policy';

it('prefers travel dates to booking dates and leaves missing or invalid dates for review',()=>{
  expect(readTripText('订票日期 2026-12-07\n乘车日期 2026年12月19日\nG104 北京南站 → 上海虹桥站\n开车时间 9:05','rail12306'))
    .toMatchObject({title:'G104',start:'2026-12-19',time:'09:05',location:'北京南站 → 上海虹桥站'});
  expect(readTripText('下单日期 2026/12/01\n酒店名称：云朵酒店\n入住日期 2027/1/2\n离店日期 2027/1/5','ctrip'))
    .toMatchObject({title:'云朵酒店',start:'2027-01-02',end:'2027-01-05'});
  expect(readTripText('预订日期 2026-12-08\n航班号：MU 5102\n乘机日期 2027-01-02\n起飞时间 11:30','ctrip'))
    .toMatchObject({title:'MU5102',start:'2027-01-02',time:'11:30'});
  const unknown=readTripText('活动名称：周末讲座\n活动日期 2026-02-30','custom');
  expect(unknown).toMatchObject({title:'周末讲座',start:''});expect(tripFields.safeParse(unknown).success).toBe(false);
  for(const url of ['javascript:alert(1)','file:///tmp/a','https://a:b@example.com'])expect(tripWebsite(url)).toBeNull();
  expect(tripWebsite('example.org/trips')).toBe('https://example.org/trips');
});

it('can import a visible railway order after the official host changes and binds other sites to their own origin',()=>{
  expect(tripPageCanImport(tripSources[0],'https://kyfw.12306.cn/otn/view/train_order.html')).toBe(true);
  for(const url of ['https://kyfw.12306.cn/otn/login/init','https://kyfw.12306.cn.example.org/order','http://kyfw.12306.cn/order'])
    expect(tripPageCanImport(tripSources[0],url)).toBe(false);
  const garden={id:'garden',name:'展园',url:'https://garden.example.org/'};
  expect(tripPageCanImport(garden,garden.url+'visit')).toBe(true);
  expect(tripPageCanImport(garden,'https://elsewhere.example.org/visit')).toBe(false);
  expect(tripPageCanImport(tripSources[1],tripSources[1].url)).toBe(false);
  expect(tripPageCanImport(tripSources[1],'https://my.ctrip.com/myinfo/all')).toBe(true);
  for(const url of ['https://my.ctrip.com/passport/login','https://my.ctrip.com.example.org/myinfo/all','https://user@my.ctrip.com/myinfo/all','http://my.ctrip.com/myinfo/flight','https://my.ctrip.com:444/myinfo/all'])
    expect(tripPageCanImport(tripSources[1],url)).toBe(false);
  expect(tripPageCanImport({id:'example',name:'自定义',url:'https://my.ctrip.com'},'https://my.ctrip.com/myinfo/all')).toBe(false);
});

it('keeps Ctrip segments, same-day separate bookings and original statuses when a file is reimported',()=>{
  const trip={order:'订单号：TEST901',title:'甲城 - 乙城\n乙城 - 丙城\n丙城送机',period:'出发日期：2027-11-11 23:15 - 2027-11-12 01:10 AB1234\n出发日期：2027-11-13 07:15 - 09:20',status:'已退票'};
  const ticket={order:'TEST902',title:'展馆通票',period:'使用日期：2027-11-12',status:'预订成功'};
  const insurance={order:'TEST904',title:'境内意外险',period:'使用日期：2027-11-11 至 2027-11-14',status:'已完成'};
  const batch=ctripOrders([trip,ticket,{...ticket,order:'TEST903'},insurance,trip,{...ticket,order:'TEST905',period:'待定'}]);
  expect(batch).toMatchObject({orders:5,skipped:0});expect(batch.items).toHaveLength(6);
  expect(batch.items.at(-1)).toMatchObject({start:'',booking:{sourcePeriod:'待定'}});
  const [first,next,visit,secondVisit,cover]=batch.items;
  expect(first).toMatchObject({title:'甲城 → 乙城',start:'2027-11-11',end:'2027-11-12',time:'23:15',booking:{status:'已退票',service:'AB1234',endTime:'01:10'}});
  expect(next).toMatchObject({title:'乙城 → 丙城',start:'2027-11-13',booking:{endTime:'09:20',extra:'丙城送机'}});
  expect(visit.booking.validity).toBeUndefined();expect(cover.booking.validity).toBe(true);
  expect(secondVisit.booking.key).not.toBe(visit.booking.key);
  expect(()=>ctripOrders([trip,{...trip,status:'已出票'}])).toThrow('同一携程订单');
  const db=new DatabaseSync(':memory:'),store=new ItineraryStore(db);
  const save=(items:typeof batch.items)=>store.change('one',{requestId:randomUUID(),change:{kind:'import-ctrip',items}});
  try{
    const original=save(batch.items);expect(save(batch.items).entries).toEqual(original.entries);
    const sparse={...first,end:'',booking:{key:first.booking.key,status:'已取消'}};
    const updated=save([sparse]).entries.find(e=>e.booking?.key===first.booking.key)!;
    expect(updated).toMatchObject({id:original.entries[0].id,end:first.end,booking:{service:'AB1234',endTime:'01:10',status:'已取消'}});
    const before=store.list('one');
    expect(()=>save([first,first])).toThrow('重复');expect(store.list('one')).toEqual(before);
    expect(()=>store.change('one',{requestId:randomUUID(),change:{kind:'save',sourceId:'rail12306',fields:first,importKey:first.booking.key}})).toThrow('来源');
    expect(store.list('two').entries).toHaveLength(0);
  }finally{db.close();}
});

it('reads each visible Ctrip card separately and only takes travel dates from its itinerary details',()=>{
  let id=0;
  const node=(tag:string,cls:string,content:string|ChromeNode[]):ChromeNode=>({
    id:++id,tag,attrs:{class:cls},...(typeof content==='string'?{text:content}:{children:content}),
  });
  const card=(order:string)=>node('li','item',[
    node('h3','','订单号：'+order+' 预订日期：2024-01-01'),
    node('div','order-info',[node('p','order-item-title','甲城 - 乙城'),node('p','order-item-txt','出发日期：2028-06-01 08:15 - 10:20 XY1234'),node('p','order-item-txt','出行人：示例')]),
    node('div','order-price-status-title','已出票'),
  ]);
  const hidden={...card('TEST111'),style:{display:'none'}};
  const rows=ctripPageRows([node('ul','orders_list',[card('TEST110'),hidden,card('TEST112')])]);
  expect(rows.map(row=>row.order)).toEqual(['TEST110','TEST112']);
  expect(JSON.stringify(rows)).not.toContain('出行人');
  const batch=ctripOrders(rows);expect(batch.items).toHaveLength(2);
  expect(batch.items[0]).toMatchObject({start:'2028-06-01',time:'08:15',booking:{service:'XY1234',status:'已出票'}});
});

it('reuses an owned order tab before the account center and distinguishes an empty query from a ticket',()=>{
  const rail=tripSources[0];
  const tab=(url:string):ChromeTabView=>({tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID(),title:'中国铁路12306网站',url,loading:false});
  const home=tab(rail.url),personal=tab('https://kyfw.12306.cn/otn/view/index.html'),order=tab('https://kyfw.12306.cn/otn/view/train_order.html');
  const other={...order,interaction:{isController:false,controlled:true,canReclaim:true}};
  expect(tripSourceTabs(rail,[home,personal,other])).toEqual([personal]);
  expect(tripSourceTabs(rail,[home,personal,order,other])).toEqual([order]);
  const second=tab(order.url);expect(tripSourceTabs(rail,[order,second])).toEqual([order,second]);
  expect(railwayPageNotice('乘车日期 2026-12-08 您没有对应的订单内容哦～')).toContain('当前查询条件下没有车票');
  expect(railwayPageNotice('您没有未完成的订单哦～')).toContain('未完成');
  expect(tripSourceTabs(rail,[home,personal,tab('https://kyfw.12306.cn/otn/view/personal_travel.html')])[0].url).toContain('personal_travel');
  expect(railwayPageNotice('使用12306APP扫描二维码完成身份核验')).toContain('扫码核验身份');
  expect(railwayPageNotice('G104 2027-02-12')).toBe('');
  expect(railwayPageNotice('G104 2027-02-12 G103 2027-02-15')).toContain('多趟车');
});

it('deduplicates confirmed imports, scopes account data across devices and preserves records from an archived source',async()=>{
  const db=new DatabaseSync(':memory:'),store=new ItineraryStore(db);
  const session1=randomUUID(),session2=randomUUID(),other=randomUUID();
  const run=itineraryHandlers(()=>store,session=>session===other?'accountB':'accountA');
  function ctx(sessionId:string):RemoteContext{return {accessMode:'public',principal:{computerId:'host',origin:'https://fixture.test',sessionId,preview:false},csrfToken:'test',signal:new AbortController().signal,assertAuthorized(){}};}
  const request=(operation:string,session:string,body?:unknown)=>run[operation]({operation,params:{},query:{},body},ctx(session)).then(result=>(result as {body:Itinerary}).body);
  const add=(change:unknown,requestId=randomUUID())=>request('itinerary.change',session1,{requestId,change});
  try{
    expect(isAllowedPublicRequest('GET','/api/itinerary')).toBe(true);expect(isAllowedPublicRequest('POST','/api/itinerary')).toBe(true);
    const source={kind:'source',name:'展馆',url:'https://example.org/trips'},state=await add(source),sourceId=state.sources.at(-1)!.id;
    const fields={title:'展览',start:'2027-01-02',end:'',time:'10:00',location:'展馆'};
    const body={kind:'save',sourceId,fields,importKey:'a'.repeat(64)},id=randomUUID();
    await add(body,id);const retry=await add(body,id);
    expect(retry.entries).toHaveLength(1);expect(retry.revision).toBe(2);
    await expect(add({...body,fields:{...fields,title:'其他'}},id)).rejects.toThrow('同一操作');
    await add({...body,importKey:'b'.repeat(64)});
    expect((await request('itinerary.list',session2)).entries).toHaveLength(1);
    expect((await request('itinerary.list',other)).entries).toHaveLength(0);
    const archived=await add({kind:'archive',sourceId});
    expect(archived.sources.at(-1)?.archived).toBe(true);expect(archived.entries).toHaveLength(1);
    expect((await add(source)).sources.at(-1)?.archived).toBe(false);
    await add({kind:'remove',id:retry.entries[0].id});
    expect((await add(body,id)).entries).toHaveLength(0);
    await expect(request('itinerary.list','paired-room:guest')).rejects.toThrow();
  }finally{db.close();}
});
