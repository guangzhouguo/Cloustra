import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {tripHotels} from '../src/server/travel/hotel-pages';
import {publicPage} from '../src/server/travel/public-page';

const proxyGet=vi.hoisted(()=>vi.fn());
vi.mock('node:https',async importActual=>({...await importActual<typeof import('node:https')>(),get:proxyGet}));
const signal=new AbortController().signal;
const query={checkIn:'2027-01-07',checkOut:'2027-02-15',city:'拉萨',people:4,rooms:2,maxNight:500};
const trip='https://hk.trip.com';
const list=trip+'/hotels/list?checkin=2027-01-07&checkout=2027-02-15&curr=CNY&adult=4&city=41&roomQuantity=2';
const refused=new TypeError('fetch failed',{cause:{code:'ECONNREFUSED'}});
const direct=vi.fn();
function respond(page:string,statusCode=200){
  proxyGet.mockImplementation((_url,_opts,receive)=>{
    receive(Object.assign(Readable.from([Buffer.from(page)]),{statusCode}));
    return new EventEmitter();
  });
}
beforeEach(()=>{
  vi.stubEnv('HTTPS_PROXY','http://127.0.0.1:23923');
  vi.stubGlobal('fetch',direct.mockRejectedValue(refused));
  respond('public');
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();direct.mockReset();proxyGet.mockReset();});

it('recovers a public two-room, 39-night search after a connection refusal and still verifies the payment breakdown',async()=>{
  const card={
    hotelInfo:{summary:{hotelId:'123'},statusInfo:{status:1},nameInfo:{name:'示例酒店'},positionInfo:{cityId:41}},
    roomInfo:[{summary:{type:'saleRoom',saleRoomName:'标准大床房',roomQuantity:2,isHourRoom:false},
      statusInfo:{checkIn:'20270107',checkOut:'20270215'},guestInfo:{adultCount:2,childCount:0},
      priceInfo:{currency:'CNY',isHiddenPrice:false,priceExplanation:'總額：CNY10,458\n2間 x 39晚（連稅及附加費）'},
      priceInfoLayer:{payInfo:{roomQuantityDays:{title:'2間 x 39晚'},total:{content:'CNY10,458.00'}}}}]};
  const data={searchBarData:{calendarInfo:{checkIn:query.checkIn,checkOut:query.checkOut,nights:39},
    destinationInfo:{cityId:41},guestInfo:{roomsNum:2,adultsNum:4,childNum:0}},initListData:{hotelList:[card]}};
  const html=()=>'<script>self.__next_f.push('+JSON.stringify([1,'Jb:'+JSON.stringify([['$','@d',null,data]])])+')</script>';
  respond(html());
  expect(await tripHotels(query,41,signal)).toMatchObject([{kind:'exact',total:10458,nightly:134.08}]);
  expect(direct).toHaveBeenCalledOnce();
  expect(proxyGet).toHaveBeenCalledOnce();
  expect(proxyGet.mock.calls[0][0].href).toBe(list);
  expect(proxyGet.mock.calls[0][1].headers).toEqual({'Accept-Encoding':'identity'});
  card.roomInfo[0].priceInfoLayer.payInfo.roomQuantityDays.title='2間 x 38晚';
  respond(html());
  expect(await tripHotels(query,41,signal)).toEqual([]);
});
it('allows the two public Trip.com route formats only after a connection error',async()=>{
  for(const path of ['airport-nrt-sin','tokyo-to-singapore/airfares-tyo-sin']){
    expect(await publicPage(trip+'/flights/'+path+'/?curr=CNY',signal)).toBe('public');
  }
  expect(proxyGet).toHaveBeenCalledTimes(2);
  direct.mockResolvedValue(new Response('direct'));
  expect(await publicPage(list,signal)).toBe('direct');
  expect(proxyGet).toHaveBeenCalledTimes(2);
});
it('does not proxy addresses, API credentials, unrelated URLs or nonlocal and authenticated proxies',async()=>{
  vi.stubEnv('CLOUSTRA_TRAVELPAYOUTS_TOKEN','example');
  for(const url of [list+'&key=example','https://api.map.baidu.com/direction/v2/driving?origin=home',
    'https://api.travelpayouts.com/aviasales/v3/prices_for_dates?currency=cny',trip+'/hotels/list?address=test',
    trip+'/flights/airport-pek-hkg/?curr=CNY&extra=other']){
    await expect(publicPage(url,signal)).rejects.toBe(refused);
  }
  for(const proxy of ['http://example.org:8080','http://user:pass@127.0.0.1:3128']){
    vi.stubEnv('HTTPS_PROXY',proxy);
    await expect(publicPage(list,signal)).rejects.toBe(refused);
  }
  expect(proxyGet).not.toHaveBeenCalled();
});
it('does not retry HTTP denials, redirections, TLS errors, or cancellations and enforces the same response cap',async()=>{
  for(const status of [302,403,429,503]){
    direct.mockResolvedValueOnce(new Response('no',{status}));
    await expect(publicPage(list,signal)).rejects.toMatchObject({httpStatus:status});
  }
  direct.mockRejectedValueOnce(new TypeError('direct',{cause:{code:'ERR_TLS_CERT_ALTNAME_INVALID'}}));
  await expect(publicPage(list,signal)).rejects.toThrow('direct');
  await expect(publicPage(list,AbortSignal.abort())).rejects.toThrow();
  expect(proxyGet).not.toHaveBeenCalled();
  respond('no',429);
  await expect(publicPage(list,signal)).rejects.toMatchObject({httpStatus:429});
  respond('a'.repeat(6*1024*1024+1));
  await expect(publicPage(list,signal)).rejects.toThrow('查询结果过大');
});
