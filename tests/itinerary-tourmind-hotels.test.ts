import {beforeEach,expect,it,vi} from 'vitest';
import {tourmindHotels} from '../src/server/travel/tourmind-hotels';
import {tourmindPost} from '../src/server/travel/tourmind';
import {hotelChoice,hotelTotal,type HotelQuery} from '../src/shared/trip-hotels';

vi.mock('../src/server/travel/tourmind.js',()=>({tourmindPost:vi.fn()}));
const post=vi.mocked(tourmindPost);
const signal=new AbortController().signal;
const query:HotelQuery={city:'杭州市',checkIn:'2027-01-07',checkOut:'2027-01-09',rooms:2,people:4,maxNight:180};
const city={region_id:1328,name_cn:'杭州',region_type:'City',country:'China'};
const property={hotel_id:17,name_cn:'杭州测试酒店（西湖店）',region_id:'1328',country:'China'};
const stay={check_in_date:query.checkIn,check_out_date:query.checkOut,adults:2,room_count:2,children:0,children_ages:[]};
const product={max_occupancy:2,rate:{currency:'CNY',total_price:715.2,per_night_price:178.8,is_on_request:false,
  stripe_payment_fee:{currency:'CNY',fee_amount:25.03,payable_amount:740.23}}};
function locate(hotels=[property],regions=[city]){
  post.mockResolvedValueOnce({ok:true,data:{regions,hotels}});
}
function item(products:unknown[]=[product],hotel_id='17'){
  return {ok:true,hotel_id,data:{web_url:'https://p.tourmind.com/zh-CN/skills/access#ticket=private',
    room_types:[{name:'双床房',products}]}};
}
function quotes(...results:unknown[]){
  post.mockResolvedValueOnce({ok:true,data:{results}});
}
beforeEach(()=>{post.mockReset();});

it('matches city and country, batches IDs only, and prices two rooms for two nights exactly once',async()=>{
  locate([property,{...property,hotel_id:33,region_id:'999'}],[{...city,country:'United States'},city]);
  quotes(item(),item([product],'33'));
  const offers=await tourmindHotels(query,signal);
  expect(post.mock.calls.map(([op,body])=>[op,body])).toEqual([
    ['search_location',{keyword:'杭州'}],['batch_query_room_rates',{hotel_ids:['17'],...stay}],
  ]);
  expect(offers).toHaveLength(1);
  const offer=offers[0];
  expect(offer).toMatchObject({name:property.name_cn,source:'TourMind',kind:'exact',nightly:178.8,total:715.2});
  expect(hotelTotal(query,offer)).toBe(715.2);
  expect(hotelChoice.safeParse({query,offer,checkedAt:new Date().toISOString()}).success).toBe(true);
  expect(offer.detail).toContain('另付 ¥25.03');
  expect(offer.detail).toContain('Google');
  expect(new URL(offer.url).origin).toBe('https://www.google.com');
  expect(JSON.stringify(offers)).not.toContain('ticket');
});

it('never sends unrecognised destinations, invalid dates, mixed occupancy or cancelled requests',async()=>{
  for(const diff of [{city:'陌生门牌地址'},{checkOut:query.checkIn},{people:3},{rooms:0}]){
    expect(await tourmindHotels({...query,...diff},signal)).toEqual([]);
  }
  await expect(tourmindHotels(query,AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});
  expect(post).not.toHaveBeenCalled();
});

it('refuses ambiguous cities and does not silently widen to a nearby city',async()=>{
  locate([property],[city,{...city,region_id:69}]);
  expect(await tourmindHotels(query,signal)).toEqual([]);
  expect(post).toHaveBeenCalledTimes(1);
});

it('looks up the exact region when static suggestions are outside the city, never using the cached list price',async()=>{
  locate([{...property,region_id:'15555',country:'Japan'}],[{...city,country:'Japan',region_id:3263,name_cn:'东京'}]);
  post.mockResolvedValueOnce({ok:true,data:{hotels:[{hotel_id:'29',hotel_name_cn:'东京酒店',min_price:60}]}});
  quotes(item([],'29'));
  expect(await tourmindHotels({...query,city:'东京'},signal)).toEqual([]);
  expect(post.mock.calls[1].slice(0,2)).toEqual(['search_hotels',{region_id:'3263',location_name:'东京',highest_price:720,...stay}]);
  expect(post.mock.calls[2][1]).toEqual({hotel_ids:['29'],...stay});
});

it('includes hotels indexed under an identically named city-state but not under an airport or metro region',async()=>{
  const sg={region_id:2882,name_cn:'新加坡',country:'Singapore',region_type:'City'};
  locate([{...property,region_id:'174',country:sg.country,name_cn:'新加坡测试酒店'},
    {...property,hotel_id:18,region_id:'1300',country:sg.country}],
    [sg,{...sg,region_id:174,region_type:'Country'},{...sg,region_id:1300,region_type:'Multi_city_vicinity'}]);
  quotes(item());
  expect((await tourmindHotels({...query,city:sg.name_cn},signal))[0].name).toBe('新加坡测试酒店');
  expect(post.mock.calls[1][1]).toEqual({hotel_ids:['17'],...stay});
});

it('rejects non-CNY, unconfirmed rooms, occupancy, inventory, date and price mismatches',async()=>{
  locate();
  const rates=[{currency:'USD'},{is_on_request:true},{is_on_request:undefined},{total_price:178.8},{per_night_price:715.2},
    {room_count:1},{check_in_date:'2027-01-08'},{allotment:1},{stripe_payment_fee:{...product.rate.stripe_payment_fee,fee_amount:99}}];
  quotes(item([...rates.map(diff=>({...product,rate:{...product.rate,...diff}})),
    {...product,max_occupancy:1},{...product,adults:1},{...product,children:1},{...product,allotment:0}]),
    {...item(),check_out_date:'2027-01-10'},item([product],'98'),{...item(),ok:false});
  expect(await tourmindHotels(query,signal)).toEqual([]);
});

it('checks room-night caps using the unrounded total and chooses the cheapest valid product',async()=>{
  const price=(total_price:number,per_night_price:number)=>({...product,rate:{...product.rate,total_price,per_night_price,stripe_payment_fee:null}});
  locate();
  quotes(item([price(720.01,180)]));
  expect(await tourmindHotels(query,signal)).toEqual([]);
  locate();
  quotes(item([product,price(700,175),price(705,176.25)]));
  expect((await tourmindHotels(query,signal)).map(o=>o.total)).toEqual([700]);
});

it('retains successful hotel quotes on a partial timeout and propagates cancellation',async()=>{
  locate([property,{...property,hotel_id:18},{...property,hotel_id:19}]);
  quotes(item(),{hotel_id:'18',ok:false});
  post.mockRejectedValueOnce(new Error('timeout'));
  expect((await tourmindHotels(query,signal)).map(o=>o.total)).toEqual([715.2]);
  const controller=new AbortController();
  locate();
  post.mockImplementationOnce(async()=>{controller.abort();return {ok:true,data:{results:[item()]}};});
  await expect(tourmindHotels(query,controller.signal)).rejects.toMatchObject({name:'AbortError'});
});
