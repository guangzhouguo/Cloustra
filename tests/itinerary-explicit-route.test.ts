import {expect,it} from 'vitest';
import {airportMatch} from '../src/shared/trip-airports';
import {schedulePlan,tripPlan} from '../src/shared/trip-plan';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {explicitRoute,matchesSpecified,foldBoardingStops,pinFlightEndpoints,compareLocalRides,normalizeStops} from '../src/client/itinerary/explicit-route';
import {airAlternatives,railReturn,roundIntent} from '../src/client/itinerary/round-trip';
import {comparePlans,describeRoute,transferFor,queriesFor} from '../src/client/itinerary/service-plans';
import {recoverRides} from '../src/client/itinerary/ride-recovery';

const today='2098-12-15',base=blankPlan(today);
const flight=(to:string)=>({...newLeg(to),mode:'飞机' as const,travel:145,buffer:90});
const ride=(to:string)=>({...newLeg(to),mode:'打车' as const,travel:35});
const single=(s:string)=>explicitRoute(s,today,base)?.draft;

it('uses exact stations, airport identifiers, date and transport when a new direct request needs no follow-up',()=>{
  expect(single('1月3日，3个人从武汉站到长沙南站，早上7点出发，只坐直达高铁。')).toMatchObject({
    date:'2099-01-03',origin:'武汉站',start:'07:00',people:3,preferences:{direct:true},legs:[{mode:'高铁',to:'长沙南站',buffer:30}]});
  expect(single('12月24日，两人从大阪关西机场直飞韩国仁川机场，有托运行李。')).toMatchObject({
    date:'2098-12-24',people:2,legs:[{to:'韩国仁川机场',mode:'飞机',bag:true}]});
  expect(airportMatch('韩国仁川机场')).toMatchObject({airport:'ICN',zone:'Asia/Seoul'});
  expect(airportMatch('日本仁川机场')).toBeUndefined();
  expect(single('1月3日，下午2点，从义乌市后宅街道打车去义乌机场，4个人。')).toMatchObject({
    start:'14:00',origin:'义乌市后宅街道',people:4,legs:[{mode:'打车',to:'义乌机场',estimate:null}]});
});
it('never drops constraints, a second destination or a previously entered place',()=>{
  const t='1月3日，从武汉站到长沙南站，坐高铁';
  for(const addon of ['，再到广州南站','，在长沙住酒店','，下午5点前到','，只坐二等座','，预算200元','，1月12日回程','，经过岳阳东站'])
    expect(single(t+addon),addon).toBeUndefined();
  expect(single('1月3日，打车从杭州东站去西湖再去杭州站')).toBeUndefined();
  expect(single('1月3日，成都天府机场经广州白云机场转机到海口美兰机场')).toBeUndefined();
  expect(explicitRoute(t,today,{...base,origin:'汉口站'})).toBeUndefined();
  expect(explicitRoute(t,today,{...base,version:1})).toBeUndefined();
});
it('preserves elapsed time for boarding and same-stop dwell without generating phantom fares',()=>{
  const waiting={...newLeg('南京南站候车厅'),mode:'步行' as const,travel:15,buffer:5,stay:20};
  const p={...base,origin:'南京南站',legs:[waiting,{...newLeg('上海虹桥站'),buffer:30}]};
  const folded=foldBoardingStops(p);
  expect(folded.legs).toHaveLength(1);
  expect(folded.legs[0].buffer).toBe(70);
  expect(schedulePlan(folded).rows[0].depart).toBe(schedulePlan(p).rows[1].depart);
  for(const change of [{to:'南京南站北广场'},{estimate:10},{at:today+'T11:00'},{entry:{id:'id',updatedAt:'time'}}]){
    expect(foldBoardingStops({...p,legs:[{...waiting,...change},p.legs[1]]}).legs).toHaveLength(2);
  }
  const plan={...base,origin:'成都天府国际机场',legs:[ride('成都天府机场'),flight('广州白云机场')]};
  expect(foldBoardingStops(plan).legs).toHaveLength(1);
  expect(foldBoardingStops({...plan,origin:'成都天府机场T1'}).legs).toHaveLength(2);
});
it('pins only explicit airport pairs around an optional connection and keeps required shuttles',()=>{
  const p={...base,origin:'酒店',legs:[ride('义乌机场'),flight('重庆江北机场'),flight('拉萨贡嘎机场'),ride('酒店')]};
  const text='12月21日，义乌机场前往拉萨贡嘎机场，1人，允许转机。';
  expect(pinFlightEndpoints(p,text)).toMatchObject({origin:'义乌机场',legs:[{to:'重庆江北机场'},{to:'拉萨贡嘎机场'}]});
  for(const q of [text+'到酒店',text.replace('义乌机场','杭州萧山机场'),text.replace('拉萨贡嘎机场','拉萨贡嘎机场T3')])
    expect(pinFlightEndpoints(p,q)).toBe(p);
});
it('recovers a dated round trip with a nightly room limit, without inventing ticket or stay prices',()=>{
  const q='12月21日，从上海虹桥站到杭州，2人，12月22日回上海虹桥站，乘高铁，住一间酒店，每晚不超过400元。';
  const routes=railReturn(q,today,base);
  expect(routes.length).toBeGreaterThan(0);
  for(const r of routes){
    expect(tripPlan.safeParse(r.draft).success).toBe(true);
    expect(r.draft.legs[2].lodging).toEqual({city:'杭州',checkIn:'2098-12-21',checkOut:'2098-12-22',rooms:1,maxNight:400});
    expect(r.draft.legs.every(l=>!l.ticket&&!l.hotel&&l.estimate===null)).toBe(true);
    expect(queriesFor([r],false).queries.map(v=>v.date)).toEqual(['2098-12-21','2098-12-22']);
  }
  for(const text of [q+'途经嘉兴',q+'总价900元以内',q.replace('回上海虹桥站','回苏州站'),q.replace('住一间酒店','不住酒店')])
    expect(railReturn(text,today,base)).toEqual([]);
  const request=roundIntent('1月7号，从义乌站出发去拉萨，4人，2月15日回义乌站。坐飞机，打车接送，拉萨住两间房，每间每晚不超过500元。',today,base)!;
  const [first]=airAlternatives(base,request);
  expect(first.draft.legs.filter(l=>l.mode==='打车')).toHaveLength(4);
  expect(first.draft.legs.find(l=>l.lodging)?.lodging).toMatchObject({rooms:2,maxNight:500});
});
it('permits a better-priced alternate ride only with consent, unambiguous endpoints and a real result',()=>{
  const p={...base,origin:'杭州东站',people:2,legs:[{...ride('西湖博物馆'),mode:'地铁' as const}]};
  const seed=describeRoute(p),empty={results:[]},choices=comparePlans([seed],empty);
  const text='杭州东站到西湖博物馆';
  expect(recoverRides([seed],choices,empty,text)).toEqual([]);
  for(const extra of ['只坐地铁','不打车','指定接驳'])expect(recoverRides([seed],choices,empty,text+extra,'高德')).toEqual([]);
  const query=transferFor(p,0,'高德')!;
  expect(recoverRides([seed],choices,{results:[],transferIssues:[{query,endpoint:'to',reason:'地点待确认'}]},text,'高德')).toEqual([]);
  const candidates=recoverRides([seed],choices,empty,text,'高德');
  expect(candidates).toHaveLength(1);
  expect(comparePlans(candidates,empty)).toEqual([]);
  const fare={...transferFor(candidates[0].draft,0,'高德')!,minutes:32,detail:'单车',checkedAt:new Date().toISOString()};
  expect(comparePlans(candidates,{results:[],transfers:[{...fare,fare:null}]})).toEqual([]);
  const result=comparePlans(candidates,{results:[],transfers:[{...fare,fare:48}]});
  expect(schedulePlan(result[0].draft)).toMatchObject({subtotal:48,missing:0});
  expect(p.legs[0].mode).toBe('地铁');
});

it('keeps the same local endpoints and start time when comparing metro and taxi',()=>{
  const q='12月24日，杭州东站到杭州西湖音乐喷泉，2人，早上10点，地铁或者打车。';
  const routes=compareLocalRides(q,today,base);
  expect(routes.map(r=>r.draft.legs[0].mode)).toEqual(['打车','地铁']);
  for(const route of routes){
    expect(route.draft).toMatchObject({origin:'杭州东站',start:'10:00',people:2,legs:[{to:'杭州西湖音乐喷泉'}]});
    expect(tripPlan.safeParse(route.draft).success).toBe(true);
  }
  expect(transferFor(routes[1].draft,0,'高德')?.mode).toBe('地铁');
  expect(compareLocalRides(q+'然后再去西湖',today,base)).toEqual([]);
});
it('applies an evening return time only to the final return leg and keeps the requested visit',()=>{
  const p={...base,origin:'北京首都机场',legs:[{...flight('上海虹桥机场'),stay:180},flight('北京首都国际机场')]};
  const plan=normalizeStops(p,'当日晚上坐飞机原路返回');
  expect(plan.legs[1].notBefore).toBe(today+'T18:00');
  expect(plan.legs[0].stay).toBe(180);
  expect(normalizeStops({...p,version:1},'当天晚上返回').legs[1].notBefore).toBeUndefined();
});

it('can reprice a last mile to the actual named sight, without removing a requested visit',()=>{
  const train={...newLeg('杭州东站'),travel:65,buffer:30};
  const metro={...ride('龙翔桥站'),mode:'地铁' as const};
  const walk={...ride('西湖音乐喷泉'),mode:'步行' as const,travel:12};
  const p={...base,origin:'上海虹桥站',legs:[train,metro,walk]};
  const seed=describeRoute(p),[query]=queriesFor([seed],false).queries;
  const market={results:[{query,checkedAt:new Date().toISOString(),notices:[],offers:[{date:query.date,from:query.from,to:query.to,depart:'10:00',arrive:'11:05',price:95,days:0,
    number:'G19',operator:'测试',source:'同程旅行',seat:'二等座',url:'https://m.ly.com/'}]}]};
  const choices=comparePlans([seed],market);
  const issue={query:transferFor(choices[0].draft,1,'高德')!,reason:'地名待确认',endpoint:'to' as const};
  const recover=(text:string)=>recoverRides([seed],choices,{...market,transferIssues:[issue]},text,'高德');
  const q='从上海虹桥站到杭州东站，再去杭州西湖音乐喷泉。';
  const [alt]=recover(q);
  expect(alt.draft.legs).toMatchObject([{to:'杭州东站'},{mode:'打车',to:'杭州西湖音乐喷泉'}]);
  expect(comparePlans([alt],market)).toHaveLength(0);
  expect(recover(q+'途经龙翔桥')).toEqual([]);
  expect(recover(q+'不要打车')).toEqual([]);
  expect(normalizeStops({...p,legs:[ride('外滩')]},'上海虹桥站到上海市黄浦区外滩。').legs[0].to).toBe('上海市黄浦区外滩');
});

it('keeps a resolved airport pair and early check-in, but never overrides explicit years, hours and terminals',()=>{
  const q='1月7日两人从成都天府飞南京禄口，有托运。';
  const p=single(q)!;
  const d={...p,origin:'成都天府机场',budget:2400,start:'06:00',
    legs:[{...p.legs[0],to:'南京禄口机场',buffer:120}]};
  expect(matchesSpecified(d,p,q)).toBe(true);
  expect(matchesSpecified(d,p,q+'早上8点出发')).toBe(false);
  expect(matchesSpecified({...d,date:'2100-01-07'},p,'2099年'+q)).toBe(false);
  expect(matchesSpecified({...d,origin:'成都天府机场T2'},p,q)).toBe(false);
  expect(matchesSpecified({...d,origin:'成都双流机场'},p,q)).toBe(false);
});
it('keeps both airports on luggage requests and distinguishes a bag from a checked bag',()=>{
  expect(single('1月13日，1人从上海虹桥机场飞北京首都机场，带托运行李。')?.legs).toMatchObject([{to:'北京首都机场',bag:true}]);
  expect(single('1月18日，4人从乌鲁木齐天山国际机场飞杭州萧山机场，带行李。')).toMatchObject({people:4,origin:'乌鲁木齐天山国际机场',legs:[{to:'杭州萧山机场',bag:false}]});
  expect(single('1月18日，4人从乌鲁木齐天山国际机场飞杭州萧山机场，带行李，到酒店。')).toBeUndefined();
});
it('requests a through metro fare between specified endpoints without inventing intermediate gates',()=>{
  const p=single('12月23号，3人从武汉站到黄鹤楼，优先地铁。')!;
  expect(transferFor(p,0,'高德')).toMatchObject({from:'武汉站',to:'黄鹤楼',strategy:'地铁优先'});
  expect(single('12月23号，3人从武汉站经复兴路站到黄鹤楼，优先地铁。')).toBeUndefined();
});
it('removes duplicate check-in and airport exit waypoints, keeping airport time and the requested taxi',()=>{
  const p={...base,origin:'杭州萧山机场',legs:[
    {...newLeg('杭州萧山机场值机区'),mode:'步行' as const,travel:null},
    {...newLeg('杭州萧山机场'),mode:'其他' as const,travel:90},
    {...flight('重庆江北国际机场'),buffer:0,stay:30},
    {...newLeg('重庆江北国际机场到达层打车点'),mode:'步行' as const,travel:null},
    ride('重庆北站')]};
  expect(foldBoardingStops(p).legs).toMatchObject([{mode:'飞机',buffer:90,stay:30},{mode:'打车',to:'重庆北站'}]);
});
it('keeps a transport-only final stop without charging for a model-added visit',()=>{
  const q='从广州南站坐高铁到深圳北站，再去深圳世界之窗，地铁优先。';
  const p={...base,origin:'广州南站',legs:[newLeg('深圳北站'),{...newLeg('世界之窗'),mode:'地铁' as const},
    {...newLeg('世界之窗'),mode:'门票' as const,stay:240}]};
  expect(normalizeStops(p,q).legs).toMatchObject([{to:'深圳北站'},{to:'深圳世界之窗'}]);
  expect(normalizeStops(p,q+'需要门票').legs).toHaveLength(3);
  expect(normalizeStops({...p,version:1},q).legs).toEqual(p.legs);
});

it('separates the requested start from a model-invented train departure and keeps the return station searchable',()=>{
  const p={...base,origin:'广州南站',start:'08:00',legs:[
    {...newLeg('广州南站候车'),mode:'其他' as const,travel:0,stay:30},
    {...newLeg('长沙南站'),at:today+'T08:00'},
    {...ride('长沙南站候车'),stay:30,bag:true},
    newLeg('广州南站'),
  ]};
  const trip=normalizeStops(p,'早上8点从广州南站出发，两人坐高铁去长沙，原路返回。');
  expect(trip.legs).toMatchObject([{to:'长沙南站',at:'',buffer:30},{to:'长沙南站',stay:30,bag:true},{to:'广州南站'}]);
  expect(schedulePlan(trip).rows[0]).toMatchObject({depart:today+'T08:30',margin:null});
  expect(schedulePlan(trip).rows[2].from).toBe('长沙南站');
  for(const text of ['8点发车','坐08:00的高铁','乘车次G123','必须8点准时出发']){
    expect(normalizeStops(p,text).legs[0].at).toBe(today+'T08:00');
  }
  expect(normalizeStops({...p,version:1},'从广州南站出发')).toEqual({...p,version:1});
});
it('keeps designated pickup places and ticketed stops intact',()=>{
  const stop={...ride('深圳北站候车厅'),stay:15};
  const p={...base,origin:'酒店',legs:[stop,newLeg('广州南站')]};
  expect(normalizeStops(p,'坐高铁回广州').legs[0].to).toBe('深圳北站');
  for(const change of [{dropoff:'东门'},{to:'深圳北站候车厅北门'},{estimate:35},{entry:{id:crypto.randomUUID(),updatedAt:new Date().toISOString()}}]){
    expect(normalizeStops({...p,legs:[{...stop,...change},p.legs[1]]},'回广州').legs[0]).toEqual({...stop,...change});
  }
});

it('respects early arrival without overriding an explicit clock or edited start',()=>{
  const q='12月23日，1人从北京南站到天津站，早上乘高铁，尽量早到。';
  expect(single(q)?.start).toBe('05:00');
  expect(single(q.replace('早上','早上8点以后出发，'))?.start).toBe('08:00');
  expect(explicitRoute(q,today,{...base,start:'10:30'})?.draft.start).toBe('10:30');
  expect(single(q.replace('尽量早到','比较不同出发时间'))?.start).toBe('08:00');
});
