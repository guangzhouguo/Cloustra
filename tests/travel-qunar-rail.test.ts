import {afterEach,expect,it,vi} from 'vitest';
import {publicPage} from '../src/server/travel/public-page.js';
import {qunarRail} from '../src/server/travel/qunar-rail.js';
import {serviceOffer,type TravelQuery} from '../src/shared/trip-services.js';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const load=vi.mocked(publicPage);
const directory='https://kyfw.12306.cn/otn/resources/js/framework/station_name.js';
const stationList=`var station_names='@bji|北京|BJP|beijing|bj|1|1|北京|||@bjx|北京西|BXP|beijingxi|bjx|2|1|北京|||
@szh|深圳|SZQ|shenzhen|sz|3|2|深圳|||@szb|深圳北|IOQ|shenzhenbei|szb|4|2|深圳|||';`;
const query:TravelQuery={mode:'高铁',from:'北京西站',to:'深圳北站',date:'2026-12-20',people:1,bag:false};
const url='https://train.qunar.com/train/tickets/beijingxi-to-shenzhenbei/2026-12-20';
const signal=new AbortController().signal;
const card=`<article class="list-card rail-direct-card" data-card-kind="train" data-train-id="G897-北京西-深圳北">
<div><time class="train-depart-time" datetime="2026-12-20T21:01:00+08:00">21:01</time>
<div class="rail-direct-station">北京西</div></div>
<div class="rail-direct-duration"><time>9时56分</time></div><a class="rail-direct-train-code">G897</a>
<div><time class="train-arrive-time" datetime="2026-12-21T06:57:00+08:00">06:57</time>
<div class="rail-direct-station">深圳北</div></div>
<div class="rail-direct-price-side"><strong>¥831</strong></div>
<span class="rail-direct-seat-item"><span class="rail-direct-seat-name">二等座</span>
<strong class="rail-direct-seat-stock green">有票</strong></span>
<span class="rail-direct-seat-item"><span class="rail-direct-seat-name">商务座</span>
<strong class="rail-direct-seat-stock">抢票</strong></span></article>`;
function provide(cards:string,day='2026年12月20日',date=query.date,canonical?:string){
  load.mockImplementation(async target=>target===directory?stationList:
    `<link rel="canonical" href="${canonical??target}"><time data-travel-date datetime="${date}">${day}</time>
    <script>throw Error('never execute')</script>${cards}`);
}
afterEach(()=>load.mockReset());

it('shares the public station directory between parallel providers and verifies a dated overnight price',async()=>{
  vi.resetModules();
  const [first,second]=await Promise.all([import('../src/server/travel/rail.js'),import('../src/server/travel/qunar-rail.js')]);
  provide(card);
  const [ctrip,result]=await Promise.allSettled([first.rail(query,signal),second.qunarRail(query,signal)]);
  expect(load.mock.calls.filter(([u])=>u===directory)).toHaveLength(1);
  expect(ctrip.status).toBe('rejected');
  expect(load).toHaveBeenCalledWith(url,signal);
  expect(result.status).toBe('fulfilled');
  if(result.status!=='fulfilled')throw result.reason;
  expect(result.value).toHaveLength(1);
  expect(serviceOffer.parse(result.value[0])).toMatchObject({source:'去哪儿',url,from:'北京西',to:'深圳北',date:query.date,
    number:'G897',depart:'21:01',arrive:'06:57',days:1,price:831,seat:expect.stringContaining('参考起价')});
});

it('accepts sibling stations for city inputs only and preserves non-padded January dates',async()=>{
  provide(card.replaceAll('2026-12-20','2027-01-03').replace('2026-12-21','2027-01-04'),'2027年1月3日','2027-01-03');
  const city={...query,from:'北京市',to:'深圳',date:'2027-01-03'};
  expect(await qunarRail(city,signal)).toMatchObject([{number:'G897',days:1,price:831}]);
  expect(load).toHaveBeenCalledWith('https://train.qunar.com/train/tickets/beijing-to-shenzhen/2027-01-03',signal);
  expect(await qunarRail({...city,from:'北京站'},signal)).toEqual([]);
  expect(await qunarRail({...city,to:'深圳站'},signal)).toEqual([]);
});

it('rejects unconfirmed page dates, wrong station, invalid dates and cancellation',async()=>{
  provide(card,'2026年12月19日');
  await expect(qunarRail(query,signal)).rejects.toThrow(/日期/);
  provide(card,undefined,'2026-12-19');
  await expect(qunarRail(query,signal)).rejects.toThrow(/日期/);
  provide(card,undefined,undefined,url.replace('2026','2027'));
  await expect(qunarRail(query,signal)).rejects.toThrow(/日期/);
  load.mockClear();
  await expect(qunarRail({...query,from:'北京西站?x=1'},signal)).rejects.toThrow(/站名/);
  await expect(qunarRail({...query,date:'2026-02-31'},signal)).rejects.toThrow(/日期/);
  await expect(qunarRail(query,AbortSignal.abort())).rejects.toThrow();
  expect(load.mock.calls.filter(([u])=>u!==directory)).toHaveLength(0);
});

it('skips copied, hidden, transfer, mismatched, wrong-day and inconsistent train rows',async()=>{
  provide([card.replace('2026-12-20T','2026-12-19T'),card.replace('2026-12-21T','2026-12-20T'),
    card.replace('9时56分','9时55分'),card.replace('>06:57<','>07:00<'),card.replace('+08:00','+09:00'),
    card.replace('data-card-kind="train"','data-card-kind="transfer"'),card.replace('G897-','G898-'),
    card.replaceAll('G897','K897'),'<div hidden>'+card+'</div>',card.replace('class="train-arrive-time"','style="display:none"')].join(''));
  expect(await qunarRail(query,signal)).toEqual([]);
});

it('does not promise a group fare from unknown quantities, another seat class, waitlisting or hidden prices',async()=>{
  const available=card.replace('有票','3张').replace('831','831.5');
  for(const row of [card,card.replace('有票','2张'),card.replace('有票','候补').replace('抢票','5张'),
    card.replace('有票','抢票'),available.replace('二等座','预售预约'),available.replace('831.5','待核'),
    available.replace('class="rail-direct-price-side"','class="rail-direct-price-side" hidden'),
    available.replace('class="rail-direct-seat-item"','class="rail-direct-seat-item" style="display:none"')]){
    provide(row);
    expect(await qunarRail({...query,people:3},signal)).toMatchObject([{price:null,seat:expect.stringContaining('时刻')}]);
  }
  provide(available);
  expect(await qunarRail({...query,people:3},signal)).toMatchObject([{price:831.5}]);
});

const inventory=(options:{status?:string;offset?:number;date?:string;seats?:unknown[][];limit?:number;id?:string}={})=>{
  const seats=options.seats??[['二等座','831',99,'in_stock','有票',0],['商务座','1950',0,'sold_out','售罄',0]];
  const value={trains:{
    encoding:'tuple_v1',
    fields:['id','no','departStation','arriveStation','depart','arrive','arriveDayOffset','duration','price','lowestSeatName','type','status','featured','serviceMask','seatStart','seatLen'],
    seatFields:['name','price','ticketCount','stockStatus','stockText','hasDiscount'],
    data:[[options.id??'G897-北京西-深圳北','G897','北京西','深圳北',options.date??'2026-12-20 21:01','2026-12-21 06:57',1,
      '9小时56分','831','二等座','highspeed',options.status??'bookable',0,0,options.offset??0,seats.length]],
    seatData:seats,
  },seatInventoryRules:{version:'v1',abundantTicketRule:{displayText:'有票',lowerBoundExclusive:options.limit??20}}};
  return '<script id="pageData" type="application/json">'+JSON.stringify(value)+'</script>';
};

it('prices groups from the published lower bound, never taking 99 to mean 99 tickets',async()=>{
  provide(card+inventory());
  for(const people of [2,4,21]){
    expect(await qunarRail({...query,people},signal)).toMatchObject([{number:'G897',price:831,seat:'二等座'}]);
  }
  expect(await qunarRail({...query,people:22},signal)).toMatchObject([{price:null}]);
});

it('quotes the available class at its own price when the advertised minimum is unavailable',async()=>{
  const seatData=[['二等座','831',0,'waitlist','候补',0],['动卧','1120',4,'limited','4张',0]];
  const sleeper=card.replace('有票','候补').replace('商务座','动卧').replace('抢票','4张');
  provide(sleeper+inventory({seats:seatData}));
  expect(await qunarRail({...query,people:4},signal)).toMatchObject([{seat:'动卧',price:1120}]);
  expect(await qunarRail({...query,people:5},signal)).toMatchObject([{price:null}]);
  provide(sleeper.replace('4张','抢票')+inventory({seats:seatData}));
  expect(await qunarRail(query,signal)).toMatchObject([{price:null}]);
});

it('rejects corrupt seat maps, stale rows, inventory conflicts and dormant bookings',async()=>{
  for(const body of [inventory({offset:1}),inventory({date:'2026-12-19 21:01'}),inventory({id:'G898-北京西-深圳北'}),
    inventory({limit:2}),inventory({status:'waitlist'}),inventory({seats:[['二等座','99',99,'in_stock','有票',0]]}),
    inventory({seats:[['二等座','831',99,'sold_out','有票',0]]}),inventory().replace('ticketCount','other'),
    inventory()+inventory(),'<script id="pageData" type="application/json">throw Error("invalid")</script>']){
    provide(card+body);
    expect(await qunarRail(query,signal)).toMatchObject([{number:'G897',price:null}]);
  }
});

it('allows regular trains only when requested, verifying the fare and stock of the exact berth',async()=>{
  const sleeper=card.replaceAll('G897','Z21').replace('二等座','硬卧');
  const data=inventory().replaceAll('G897','Z21').replaceAll('二等座','硬卧').replace('highspeed','normal');
  provide(sleeper+data);
  expect(await qunarRail(query,signal)).toEqual([]);
  expect(await qunarRail({...query,mode:'火车',people:4},signal)).toMatchObject([{number:'Z21',seat:'硬卧',price:831}]);
});
