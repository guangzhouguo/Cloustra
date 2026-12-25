import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {lookupTravel} from '../src/server/travel/lookup';
import {lookupTransfers,mapProvider,testMapConnection} from '../src/server/travel/transit';
import {withTravelSettings} from '../src/server/travel/source-context';
import {publicPage} from '../src/server/travel/public-page';
import {transferQuery,type TransferQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const request=vi.mocked(publicPage);
const signal=new AbortController().signal;
const a:TransferQuery={from:'南京南站',to:'南京大学仙林校区东门',date:'2027-05-04',time:'09:45',provider:'高德'};
const b:TransferQuery={...a,provider:'百度'};
const amap=(value:unknown)=>JSON.stringify({status:'1',...value as object});
const baidu=(result:unknown)=>JSON.stringify({status:0,result});
const point=(location:string)=>({location,citycode:'025',level:'兴趣点'});
const start=point('118.8,31.97'),end=point('118.94,32.12');
function amapPoints(){
  request.mockResolvedValueOnce(amap({geocodes:[start]})).mockResolvedValueOnce(amap({geocodes:[end]}));
}
function baiduPoints(){
  const geo=(lng:number,lat:number)=>baidu({location:{lat,lng},confidence:90,precise:1,level:'门址'});
  request.mockResolvedValueOnce(geo(118.801234567,31.97)).mockResolvedValueOnce(geo(118.94,32.12));
}
const segment=(name:string)=>({bus:{buslines:[{name,departure_stop:{name:'南站'},arrival_stop:{name:'东门'}}]}});
const walk=(distance:number)=>({walking:{distance}});
const bus=(name:string,type:number)=>({vehicle_info:{type:3,detail:{name,type,on_station:'南站',off_station:'东门'}}});
const firstUrl=()=>new URL(request.mock.calls[0][0]);
const lastUrl=()=>new URL(request.mock.calls.at(-1)![0]);

beforeEach(()=>{
  vi.stubEnv('CLOUSTRA_AMAP_KEY','fixtureA');
  vi.stubEnv('CLOUSTRA_BAIDU_MAP_AK','fixtureB');
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','amap');
});
afterEach(()=>{vi.resetAllMocks();vi.unstubAllEnvs();});

it('never sends addresses to a different provider or resolves conflicting and missing credentials implicitly',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER',undefined);
  expect(mapProvider()).toBeUndefined();
  expect((await lookupTransfers([a],signal)).transferIssues?.[0].reason).toContain('配置');
  vi.stubEnv('CLOUSTRA_AMAP_KEY',undefined);
  expect(mapProvider()).toBe('百度');
  const out=await lookupTransfers([a,{...a,provider:undefined}],signal);
  expect(out.transferIssues).toHaveLength(2);
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','amap');
  expect(mapProvider()).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

it('checks date, country and incomplete addresses before external lookups',async()=>{
  const {transferIssues}=await lookupTransfers([{...a,date:'2024-01-01'},{...a,to:'东京羽田机场'},{...a,to:'拉萨市区酒店'},
    {...a,from:'义乌市后宅街道'}],signal,'2026-12-14');
  expect(transferIssues?.map(i=>i.reason).join()).toMatch(/已过.*境外.*终点.*起点/);
  expect(request).not.toHaveBeenCalled();
});

it('reports ambiguous endpoints with at most three address choices, without coordinates or credentials',async()=>{
  const points=['甲','乙','丙','丁'].map((name,i)=>({...point('118.9'+i+',32.12'),formatted_address:'南京市'+name+'路1号'}));
  request.mockResolvedValueOnce(amap({geocodes:[start]})).mockResolvedValueOnce(amap({geocodes:points}));
  const r=await lookupTransfers([a,{...a,provider:undefined}],signal);
  expect(r.transferIssues?.[0]).toMatchObject({endpoint:'to',candidates:['南京市甲路1号','南京市乙路1号','南京市丙路1号']});
  expect(r.transferIssues?.[1].candidates).toBeUndefined();
  expect(JSON.stringify(r)).not.toMatch(/fixture|118\.9/);
  expect(request).toHaveBeenCalledTimes(2);
});

it('rejects a city centroid even if unique, and distinguishes airport access from cross-city travel',async()=>{
  const query={...a,to:'拉萨贡嘎机场',from:'拉萨火车站',taxi:true};
  const route=async(level:string)=>{
    request.mockResolvedValueOnce(amap({geocodes:[point('91.06,29.62')]}))
      .mockResolvedValueOnce(amap({geocodes:[{location:'90.91,29.3',citycode:'0893',level}]}));
    if(level==='市')request.mockResolvedValueOnce(amap({geocodes:[{location:'91.1,29.6',citycode:'0891',level}]}));
    if(level==='机场')request.mockResolvedValueOnce(amap({route:{taxi_cost:120,paths:[{duration:'3000',distance:'65000'}]}}));
    return lookupTransfers([query],signal);
  };
  expect((await route('市')).transferIssues?.[0].endpoint).toBe('to');
  expect(lastUrl().searchParams.get('address')).toBe('拉萨贡嘎国际机场');
  expect(request.mock.calls.every(([url])=>!new URL(url).pathname.includes('direction/'))).toBe(true);
  expect((await route('机场')).transfers[0]).toMatchObject({fare:120,distanceMeters:65000,provider:'高德',minutes:50});
});

it('coalesces repeated map points per batch and picks the best matching transit including per-leg walking limits',async()=>{
  const transits=[
    {duration:'1100',cost:2,segments:[walk(550),segment('地铁2号线')]},
    {duration:'1200',cost:3,segments:[walk(300),segment('地铁1号线'),walk(320),segment('公交3路')]},
    {duration:'1700',cost:5,segments:[walk(310),segment('机场大巴1号线')]},
  ];
  amapPoints();
  request.mockResolvedValue(amap({route:{transits}}));
  const queries:TransferQuery[]=[
    {...a,strategy:'少步行',maxWalk:500,mode:'地铁'},
    {...a,strategy:'少换乘',maxChanges:0,avoid:['地铁']},
    {...a,strategy:'费用优先',maxWalk:100},
  ];
  const out=await lookupTransfers(queries,signal);
  expect(out.transfers[0]).toMatchObject({minutes:20,walkMeters:620,maxWalkMeters:320,changes:1,modes:['地铁','公交'],fare:3});
  expect(out.transfers[1]).toMatchObject({minutes:29,modes:['机场巴士'],changes:0});
  expect(out.transferIssues?.[0].reason).toContain('步行');
  expect(request).toHaveBeenCalledTimes(5);
  expect(new URL(request.mock.calls[2][0]).searchParams.get('strategy')).toBe('3');
});

it('keeps the last walk and the whole fare with empty Amap rail containers, but excludes actual rail and taxi legs',async()=>{
  const railway={via_stops:[],alters:[],spaces:[]};
  const endWalk={...walk(170),taxi:[],railway,bus:{buslines:[]}};
  const first={...walk(90),...segment('地铁4号线'),railway,taxi:[]};
  const path={duration:'1750',cost:'4.0',walking_distance:'300',segments:[
    first,{...segment('地铁7号线'),...walk(40),railway:{spaces:[]}},endWalk,
  ]};
  amapPoints();
  request.mockResolvedValue(amap({route:{transits:[
    {...path,cost:'1',segments:[first,{...endWalk,railway:{...railway,trip:'G72'}}]},
    {...path,cost:'1',segments:[{...first,railway:{via_stops:[{name:'中间站'}]}}]},
    {...path,cost:'2',segments:[first,{...endWalk,taxi:{distance:'1200'}}]},
    path,
  ]}}));
  const out=await lookupTransfers([{...a,maxWalk:170},{...a,maxWalk:169}],signal);
  expect(out.transfers).toHaveLength(1);
  expect(out.transfers[0]).toMatchObject({fare:4,changes:1,minutes:30,walkMeters:300,maxWalkMeters:170,modes:['地铁']});
  expect(out.transferIssues?.[0].query.maxWalk).toBe(169);
});

it('finds an exact same-city station among entrances even when geocoding found only a bus stop',async()=>{
  const name='测试南站';
  const station={...start,name,typecode:'150200',cityname:'测试市',adname:'西区'};
  // POI lookup can run before the destination gets a geocoding slot.
  request.mockImplementation(async url=>{
    const {pathname,searchParams}=new URL(url);
    if(pathname.endsWith('/geocode/geo')){
      const point=searchParams.get('address')===name?{...start,level:'公交地铁站点',formatted_address:name+'(公交站)',location:'118,32'}:end;
      return amap({geocodes:[point]});
    }
    if(pathname.endsWith('/place/text'))return amap({count:57,pois:[{...station,citycode:'0571'},{...station,name:name+'(北进站口)',typecode:'150202'},station]});
    return amap({route:{taxi_cost:'25',paths:[{duration:1200}]}});
  });
  const out=await lookupTransfers([{...a,from:name,taxi:true}],signal);
  expect(out.transfers[0].fare).toBe(25);
  expect(lastUrl().searchParams.get('origin')).toBe(start.location);
});

it('limits ambiguous road suggestions to the other stop’s city and keeps that scope separate across trips',async()=>{
  const road={...end,level:'道路'};
  request.mockImplementation(async url=>{
    const p=new URL(url).searchParams;
    if(p.has('address')){
      const name=p.get('address');
      return amap({geocodes:name==='中山路'?[road,{...road,citycode:'010'}]:[{...start,citycode:name==='甲酒店'?'025':'010'}]});
    }
    const citycode=p.get('city'),cityname=citycode==='025'?'甲市':'乙市';
    const poi={...end,citycode,cityname,adname:'东区'};
    return amap({count:25,pois:[{...poi,name:'中山路',typecode:'190301'},
      {...poi,name:'中山路步行街',typecode:'061000'},{...poi,name:'中山路(地铁站)',typecode:'150500'}]});
  });
  const out=await lookupTransfers(['甲酒店','乙酒店'].map(from=>({...a,from,to:'中山路',taxi:true})),signal);
  expect(out.transfers).toHaveLength(0);
  expect(out.transferIssues?.map(i=>i.candidates)).toEqual(['甲市','乙市'].map(city=>[city+'东区中山路步行街',city+'东区中山路(地铁站)']));
  expect(request).toHaveBeenCalledTimes(5);
});

it('matches a full terminal number and rejects two same-name physical stations',async()=>{
  const terminal={...end,typecode:'150104',name:'南京禄口国际机场2号航站楼'};
  request.mockResolvedValueOnce(amap({geocodes:[start]}))
    .mockResolvedValueOnce(amap({geocodes:[{...end,level:'公交地铁站点'}]}))
    .mockResolvedValueOnce(amap({count:23,pois:[{...terminal,name:'南京禄口机场1号航站楼'},terminal]}))
    .mockResolvedValueOnce(amap({route:{taxi_cost:80,paths:[{duration:2400}]}}));
  expect((await lookupTransfers([{...a,to:'NKG T2',taxi:true}],signal)).transfers[0].fare).toBe(80);
  request.mockResolvedValueOnce(amap({geocodes:[start]}))
    .mockResolvedValueOnce(amap({geocodes:[{...end,level:'未知'}]}))
    .mockResolvedValueOnce(amap({count:2,pois:['东区','西区'].map(adname=>({...end,adname,name:'新站',typecode:'150200'}))}));
  expect((await lookupTransfers([{...a,to:'新站',taxi:true}],signal)).transferIssues?.[0].candidates).toEqual(['东区新站','西区新站']);
});

it('sorts valid Amap trips on the requested dimension and does not pretend unreported walking is zero',async()=>{
  amapPoints();
  request.mockResolvedValue(amap({route:{transits:[
    {duration:400,cost:'',segments:[segment('地铁1号线')]},
    {duration:600,cost:'3',segments:[walk(200),segment('公交2路')]},
    {duration:700,cost:'6',segments:[walk(100),segment('地铁3号线')]},
  ]}}));
  const r=await lookupTransfers([{...a,strategy:'少步行'},{...a,strategy:'费用优先'},{...a,strategy:'时间优先'},{...a,maxWalk:0}],signal);
  expect(r.transfers.map(t=>t.fare)).toEqual([6,3,null]);
  expect(r.transfers[2].walkMeters).toBeUndefined();
  expect(r.transferIssues).toHaveLength(1);
});

it('reads Baidu drive time and fare for one vehicle without double-counting tolls or touching Amap',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','baidu');
  baiduPoints();
  request.mockResolvedValueOnce(baidu({routes:[{taxi_fee:62,toll:8,duration:841,distance:8800},{taxi_fee:10,duration:3600}]}));
  const taxi={...b,taxi:true};
  const out=await lookupTravel({archive:'a'.repeat(64),queries:[],transfers:[taxi,taxi]},signal);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.every(([u])=>new URL(u).origin==='https://api.map.baidu.com')).toBe(true);
  expect(firstUrl().pathname).toBe('/geocoding/v3/');
  expect(lastUrl().pathname).toBe('/direction/v2/driving');
  expect(Object.fromEntries(lastUrl().searchParams)).toMatchObject({origin:'31.970000,118.801235',destination:'32.120000,118.940000',coord_type:'bd09ll',ak:'fixtureB'});
  expect(out.transfers?.[0]).toMatchObject({provider:'百度',fare:62,toll:8,minutes:15,distanceMeters:8800,changes:0});
  expect(out.transfers?.[0].detail).toContain('未另加');
  expect(JSON.stringify(out)).not.toContain('fixture');
});

it('reads Baidu nested alternatives, ignoring rail and air routes in a local-transit request',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','baidu');
  baiduPoints();
  request.mockResolvedValueOnce(baidu({routes:[
    {duration:200,price:1,steps:[[{vehicle_info:{type:1}}]]},
    {duration:800,price:4,steps:[[bus('机场大巴',2)]]},
    {duration:1910,price:6,steps:[[{vehicle_info:{type:5,detail:null},distance:300}],
      [bus('地铁S1号线',1),bus('地铁2号线',1)],[bus('机场巴士',4)]]},
  ]}));
  const out=await lookupTransfers([{...b,strategy:'地铁优先'}],signal);
  expect(lastUrl().pathname).toBe('/direction/v2/transit');
  expect(Object.fromEntries(lastUrl().searchParams)).toMatchObject({departure_date:b.date,departure_time:b.time,tactics_incity:'5'});
  expect(out.transfers[0]).toMatchObject({fare:6,changes:1,minutes:32,walkMeters:300,modes:['地铁','机场巴士']});
});

it('returns a missing Baidu price separately from travel time, and rejects approximate endpoints',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','baidu');
  baiduPoints();request.mockResolvedValueOnce(baidu({routes:[{duration:530,toll:9,taxi_fee:0}]}));
  request.mockResolvedValueOnce(baidu({taxi:{detail:[{desc:'白天',total_price:50},{desc:'夜间',total_price:74}]},routes:[{price:5}]}));
  const r=await lookupTransfers([{...b,taxi:true}],signal);
  expect(r.transfers[0]).toMatchObject({fare:null,minutes:9});
  expect(lastUrl().pathname).toBe('/direction/v2/transit');
  request.mockResolvedValue(baidu({location:{lng:118.8,lat:31.97},confidence:40,precise:0,level:'道路'}));
  const u=await lookupTransfers([b],signal);
  expect(u.transferIssues?.[0].endpoint).toBe('from');
  expect(request).toHaveBeenCalledTimes(6);
});

it('distinguishes quota, permission and transport failures, including raw provider errors containing secrets',async()=>{
  for(const [infocode,expected] of [['10003','受限'],['10001','授权']]){
    request.mockResolvedValue(JSON.stringify({status:'0',infocode,info:'fixtureA'}));
    const out=await lookupTransfers([a],signal);
    expect(out.transferIssues?.[0].reason).toContain(expected);
    expect(JSON.stringify(out)).not.toContain('fixture');
  }
  request.mockRejectedValue(new Error('https://example.test/?key=fixtureA'));
  expect(JSON.stringify(await lookupTransfers([a],signal))).not.toMatch(/fixtureA|https/);
  request.mockRejectedValue(new DOMException('fixtureA','TimeoutError'));
  expect((await lookupTransfers([a],signal)).transferIssues?.[0].reason).toContain('超时');
});

it('validates preference and consent fields at the boundary',()=>{
  for(const extra of [{provider:'other'},{mode:'飞机'},{maxWalk:-1},{maxChanges:1.5},{avoid:['打车']},{strategy:'直飞'},{key:'fixture'}]){
    expect(transferQuery.safeParse({...a,...extra}).success).toBe(false);
  }
});

it('expands a local airport code and keeps the specified terminal without treating a station name as a metro ride',async()=>{
  amapPoints();
  request.mockResolvedValueOnce(amap({route:{transits:[{duration:940,cost:3,segments:[
    {walking:{distance:210},bus:[]},segment('公交12路（机场至南站地铁站）'),
  ]}]}}));
  const out=await lookupTransfers([{...a,from:'NKG T2',strategy:'不坐地铁'}],signal);
  expect(firstUrl().searchParams.get('address')).toBe('南京禄口机场T2');
  expect(out.transfers[0]).toMatchObject({modes:['公交'],walkMeters:210});
});

it('suggests structured Baidu POI candidates before routing, and omits approximate or duplicate candidates',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','baidu');
  const point={location:{lng:118.8,lat:31.97},confidence:90,precise:1,name:'中心酒店',formatted_address:'南京市中山路'};
  request.mockResolvedValueOnce(baidu(point)).mockResolvedValueOnce(JSON.stringify({status:0,count:4,poi_infos:[
    point,point,{...point,formatted_address:'南京市中山路南段'},{...point,name:'不确定',precise:0},
  ]}));
  const out=await lookupTransfers([b],signal);
  expect(request).toHaveBeenCalledTimes(2);
  expect(out.transferIssues?.[0]).toMatchObject({endpoint:'to',candidates:['南京市中山路中心酒店','南京市中山路南段中心酒店']});
});

it('uses only the request-bound map settings and never leaks a different user’s provider or host fallback',async()=>{
  const results=await Promise.all([
    withTravelSettings({CLOUSTRA_BAIDU_MAP_AK:'new-credential',CLOUSTRA_MAP_PROVIDER:'baidu'},async()=>{
      await Promise.resolve();
      expect(mapProvider()).toBe('百度');
      baiduPoints();
      request.mockResolvedValueOnce(baidu({routes:[{duration:530,taxi_fee:45}]}));
      return lookupTransfers([{...b,taxi:true}],signal);
    }),
    withTravelSettings({},async()=>{
      await Promise.resolve();
      expect(mapProvider()).toBeUndefined();
      return lookupTransfers([a],signal);
    }),
  ]);
  expect(results[0].transfers[0]).toMatchObject({provider:'百度',fare:45});
  expect(results[1].transferIssues?.[0].reason).toContain('配置');
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.every(([url])=>new URL(url).searchParams.get('ak')==='new-credential')).toBe(true);
  expect(JSON.stringify(results)).not.toContain('new-credential');
  expect(mapProvider()).toBe('高德');
});

it('shares a same-provider transit response for a missing taxi fare without confusing a bus fare or toll',async()=>{
  request.mockResolvedValueOnce(amap({geocodes:[point('118.80123499,31.97')]}))
    .mockResolvedValueOnce(amap({geocodes:[end]}))
    .mockResolvedValueOnce(amap({route:{paths:[{duration:601,tolls:6}]}}))
    .mockResolvedValueOnce(amap({route:{taxi_cost:'49.5',transits:[{cost:'3',duration:'990',segments:[segment('公交12路')]}]}}));
  const night={...a,time:'23:20'};
  const result=await lookupTransfers([{...night,taxi:true},night],signal);
  expect(result.transfers.map(t=>[t.fare,t.minutes])).toEqual([[49.5,11],[3,17]]);
  expect(result.transfers[0].detail).toContain('公交规划中的出租车估价');
  expect(request).toHaveBeenCalledTimes(4);
  expect(Object.fromEntries(lastUrl().searchParams)).toMatchObject({nightflag:'1',origin:'118.801235,31.97',time:'23:20'});
});

it('uses a single Baidu whole-trip taxi supplement and preserves drive duration when a supplement fails',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','baidu');
  for(const priced of [true,false]){
    baiduPoints();
    request.mockResolvedValueOnce(baidu({routes:[{duration:400,distance:1620,toll:7}]}));
    if(priced)request.mockResolvedValueOnce(baidu({taxi:{detail:[{total_price:19}]},routes:[{price:3}]}));
    else request.mockRejectedValueOnce(new Error('sensitive exception'));
    const result=await lookupTransfers([{...b,taxi:true}],signal);
    expect(result.transfers[0]).toMatchObject({minutes:7,fare:priced?19:null,distanceMeters:1620});
    expect(JSON.stringify(result)).not.toContain('sensitive');
  }
});

it('keeps a priced Baidu alternative paired with its own route metrics, without another request',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','baidu');
  baiduPoints();
  request.mockResolvedValueOnce(baidu({routes:[
    {duration:990,toll:8,distance:9000},{duration:1201,taxi_fee:35,distance:7900,toll:3},
  ]}));
  const result=await lookupTransfers([{...b,taxi:true}],signal);
  expect(result.transfers[0]).toMatchObject({fare:35,distanceMeters:7900,toll:3,minutes:21});
  expect(result.transfers[0].detail).toContain('备选路线');
  expect(request).toHaveBeenCalledTimes(3);
});

it('accepts full transit subtotals only once per required category and prioritises explicit totals',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','baidu');
  const rail={ticket_type:1,ticket_price:'5.5'},road={ticket_type:0,ticket_price:2};
  for(const [breakdown,total,expected] of [
    [[rail,road],null,7.5],[[rail],null,null],[[rail,rail],null,null],[[rail,road],6,6],
  ] as const){
    baiduPoints();
    request.mockResolvedValueOnce(baidu({routes:[{duration:840,price:total,price_detail:breakdown,
      steps:[[bus('地铁1号线',1)],[bus('公交2路',0)],[bus('公交3路',0)]]}]}));
    expect((await lookupTransfers([b],signal)).transfers[0].fare).toBe(expected);
  }
});

it('checks the selected provider on a fixed public route and requires a real fare for both modes',async()=>{
  for(const complete of [true,false]){
    request.mockClear();
    baiduPoints();
    request.mockResolvedValueOnce(baidu({routes:[{duration:800,taxi_fee:32}]}));
    request.mockResolvedValueOnce(baidu({routes:[{duration:1420,price:complete?5:null,steps:[[bus('地铁7号线',1)]]}]}));
    const result=await testMapConnection('百度','probe-secret',signal);
    expect(result.status).toBe(complete?'ok':'partial');
    expect(request).toHaveBeenCalledTimes(4);
    expect(request.mock.calls.map(([u])=>new URL(u).searchParams.get('address'))).toEqual(['北京南站','北京西站',null,null]);
    expect(request.mock.calls.every(([u])=>new URL(u).hostname==='api.map.baidu.com'&&new URL(u).searchParams.get('ak')==='probe-secret')).toBe(true);
    expect(result.message).not.toContain('probe-secret');
  }
});

it('checks each API independently but never counts a failed geocoder, a timeout or a restricted key as healthy',async()=>{
  expect((await testMapConnection('高德','  ',signal)).status).toBe('denied');
  expect(request).not.toHaveBeenCalled();
  for(const [provider,data,status,description] of [
    ['高德',{status:'0',infocode:'10005'},'denied','白名单'],
    ['高德',{status:'0',infocode:'10041'},'denied','授权'],
    ['高德',{status:'0',infocode:'40000'},'limited','受限'],
    ['百度',{status:101},'denied','授权'],
    ['百度',{status:211},'denied','签名'],
    ['百度',{status:401},'limited','受限'],
    ['百度',{status:2},'unavailable','参数'],
  ] as const){
    request.mockResolvedValue(JSON.stringify({...data,message:'fixture-secret'}));
    const r=await testMapConnection(provider,'fixture-secret',signal);
    expect(r.status).toBe(status);
    expect(r.message).toContain(description);
    expect(r.message).not.toContain('fixture-secret');
  }
  request.mockRejectedValue(Object.assign(new Error('fixture-secret'),{httpStatus:401}));
  expect((await testMapConnection('百度','fixture-secret',signal)).status).toBe('denied');
  request.mockRejectedValue(new DOMException('fixture-secret','TimeoutError'));
  const timeout=await testMapConnection('高德','fixture-secret',signal);
  expect(timeout.status).toBe('timeout');
  expect(timeout.message).not.toContain('fixture-secret');
});

it('looks up a named gate once on the consented map when geocoding stops at the campus',async()=>{
  const campus={...end,formatted_address:'南京大学仙林校区'};
  const gate={location:'118.94871,32.121',citycode:'025',name:'南京大学(仙林校区)-东门'};
  request.mockResolvedValueOnce(amap({geocodes:[start]})).mockResolvedValueOnce(amap({geocodes:[campus]}))
    .mockResolvedValueOnce(amap({count:'1',pois:[gate]}))
    .mockResolvedValueOnce(amap({route:{paths:[{duration:1800}],taxi_cost:59}}));
  const out=await lookupTransfers([{...a,taxi:true},{...a,taxi:true,time:'10:30'}],signal);
  expect(out.transfers.map(r=>r.fare)).toEqual([59,59]);
  expect(request).toHaveBeenCalledTimes(4);
  const place=new URL(request.mock.calls[2][0]);
  expect(place.origin+place.pathname).toBe('https://restapi.amap.com/v3/place/text');
  expect(Object.fromEntries(place.searchParams)).toMatchObject({keywords:a.to,city:'025',citylimit:'true'});
  expect(lastUrl().searchParams.get('destination')).toBe(gate.location);
});

it('never silently chooses another terminal, a partial page of results or a different city',async()=>{
  const poi={location:'118.8,31.73',citycode:'025',name:'南京禄口国际机场-T2航站楼'};
  for(const [count,data] of [[1,{...poi,name:'南京禄口机场T1'}],[2,poi],[1,{...poi,citycode:'010'}]] as const){
    request.mockClear();
    request.mockResolvedValueOnce(amap({geocodes:[start]})).mockResolvedValueOnce(amap({geocodes:[{...end,level:'城市'}]}))
      .mockResolvedValueOnce(amap({count,pois:[data]}));
    const out=await lookupTransfers([{...a,to:'NKG T2',taxi:true}],signal);
    expect(out.transferIssues?.[0].endpoint).toBe('to');
    expect(request).toHaveBeenCalledTimes(3);
    expect(lastUrl().searchParams.get('keywords')).toBe('南京禄口机场T2');
    expect(JSON.stringify(out)).not.toContain('118.8');
  }
  request.mockClear();
  request.mockResolvedValueOnce(amap({geocodes:[start]})).mockResolvedValueOnce(amap({geocodes:[]}));
  await lookupTransfers([{...a,to:'NKG T2',provider:undefined,taxi:true}],signal);
  expect(request).toHaveBeenCalledTimes(2);
});

it('checks the alternate airport name outside the city and keeps the precise hotel branch',async()=>{
  const hotel='拉薩星湖客棧（公園店）';
  const airport='拉萨贡嘎机场',full='拉萨贡嘎国际机场';
  const city={...end,citycode:'0891',level:'市',formatted_address:'西藏自治区拉萨市'};
  const site={...start,citycode:'0893',formatted_address:'西藏自治区山南市贡嘎县'+full};
  const branch={...end,citycode:'0891',cityname:'拉萨市',name:'拉萨星湖客栈(公园店)',typecode:'100100'};
  request.mockImplementation(async url=>{
    const {pathname,searchParams}=new URL(url);
    if(pathname.endsWith('place/text'))return amap({count:2,pois:[{...branch,name:'拉萨星湖客栈(南站店)'},branch]});
    if(pathname.endsWith('driving'))return amap({route:{taxi_cost:'105',paths:[{duration:3000}]}});
    const name=searchParams.get('address');
    return amap({geocodes:name===airport?[city]:name===full?[site]:[city,{...city,level:'兴趣点',formatted_address:'拉萨星湖客栈(南站店)'}]});
  });
  const out=await lookupTransfers([{...a,from:airport,to:hotel,taxi:true}],signal);
  expect(out.transfers[0]).toMatchObject({fare:105,minutes:50,from:airport,to:hotel});
  expect(lastUrl().searchParams.get('origin')).toBe(start.location);
  expect(lastUrl().searchParams.get('destination')).toBe(end.location);
});
it('does not substitute an airport shop for an imprecise airport or discard a hotel branch',async()=>{
  const city={...start,level:'市'};
  request.mockImplementation(async url=>{
    const {pathname,searchParams}=new URL(url);
    if(pathname.endsWith('place/text'))return amap({count:1,pois:[{...end,name:'星湖大酒店',typecode:'100103'}]});
    const name=searchParams.get('address');
    if(name==='南京禄口机场')return amap({geocodes:[city]});
    if(name==='南京禄口国际机场')return amap({geocodes:[{...start,formatted_address:'南京禄口国际机场便利店'}]});
    return amap({geocodes:[{...end,formatted_address:'南京星湖酒店(南站店)'}]});
  });
  const out=await lookupTransfers([{...a,from:'南京禄口机场',to:'南京星湖酒店(公园店)',taxi:true},
    {...a,from:'南京站',to:'南京星湖酒店(公园店)',taxi:true}],signal);
  expect(out.transferIssues?.map(t=>t.endpoint)).toEqual(['from','to']);
  expect(request.mock.calls.every(([url])=>!new URL(url).pathname.includes('direction/'))).toBe(true);
});

it.each(['empty','wrong city','incomplete','duplicate','fuzzy'])('scopes a hotel branch to its own city after a %s result',async kind=>{
  const name='铂思湾酒店(杭州西湖湖滨涌金广场店)',to='杭州'+name;
  const station={...start,citycode:'0571',city:'杭州市'};
  const hotel={...end,citycode:'0571',cityname:'杭州市',adname:'上城区',typecode:'100000',name};
  const unrelated={...hotel,cityname:'防城港市',adname:'港口区',citycode:'0770',city:'防城港市',formatted_address:to};
  const branch=kind==='fuzzy'?{...hotel,name:'铂思湾酒店(武林广场店)'}:hotel;
  const pois=[unrelated,{...hotel,name:'涌金广场餐馆',typecode:'050000'},branch];
  if(kind==='duplicate')pois.push({...branch,location:'120.17,30.27'});
  request.mockImplementation(async url=>{
    const {pathname,searchParams}=new URL(url);
    if(pathname.endsWith('place/text'))return amap({count:pois.length+Number(kind==='incomplete'),pois});
    if(pathname.endsWith('driving'))return amap({route:{taxi_cost:25,paths:[{duration:960}]}});
    return amap({geocodes:searchParams.get('address')===to?kind==='wrong city'?[unrelated]:[]:[station]});
  });
  const out=await lookupTransfers([{...a,from:'杭州东站',to,taxi:true}],signal);
  const urls=request.mock.calls.map(([url])=>new URL(url));
  const query=urls.find(u=>u.pathname.endsWith('place/text'))?.searchParams;
  expect(query?.get('city')).toBe('杭州');
  expect(query?.get('citylimit')).toBe('true');
  if(kind==='empty'||kind==='wrong city'){
    expect(out.transfers).toHaveLength(1);
    expect(lastUrl().searchParams.get('destination')).toBe(hotel.location);
  }else{
    expect(out.transferIssues?.[0].candidates).toEqual(['杭州市上城区'+branch.name]);
    expect(urls.some(u=>u.pathname.includes('direction/'))).toBe(false);
  }
});

it('accepts an exact county-level branch without treating the prefecture as its city',async()=>{
  const hotel={...end,citycode:'0579',cityname:'金华市',adname:'义乌市',name:'示例酒店(中心店)',typecode:'100000'};
  request.mockImplementation(async url=>{
    const {pathname,searchParams}=new URL(url);
    if(pathname.endsWith('place/text'))return amap({count:2,pois:[{...hotel,adname:'东阳市'},hotel]});
    if(pathname.endsWith('driving'))return amap({route:{taxi_cost:25,paths:[{duration:960}]}});
    return amap({geocodes:searchParams.get('address')==='义乌站'?[{...start,citycode:'0579'}]:[]});
  });
  const out=await lookupTransfers([{...a,from:'义乌站',to:'义乌示例酒店(中心店)',taxi:true}],signal);
  expect(out.transfers).toHaveLength(1);
  expect(lastUrl().searchParams.get('destination')).toBe(hotel.location);
});
