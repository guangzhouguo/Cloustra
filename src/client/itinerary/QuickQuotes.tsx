import {uiText} from '../language';
import {useState,type FormEvent} from 'react';
import type {Itinerary} from '../../shared/itinerary';
import {airportMatch} from '../../shared/trip-airports';
import {travelToday} from '../../shared/trip-dates';
import {hotelLocation} from '../../shared/trip-hotel-cities';
import {hotelQuery,nightsBetween} from '../../shared/trip-hotels';
import type {TripPlan} from '../../shared/trip-plan';
import {isUpcoming} from '../../shared/trip-services';
import {LiveQuotes} from './LiveQuotes';
import {blankPlan,newLeg} from './planning';
import {offsetDay} from './stays';
import './trip-quotes.css';

type Props={data:Itinerary;active:boolean;disabled:boolean};
type Mode='飞机'|'高铁'|'火车'|'住宿';
const canAdvance=(day:string)=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&day<'9999-12-31';

export default function QuickQuotes({data,active,disabled}:Props){
  const [mode,setMode]=useState<Mode>(data.serviceSearch?'飞机':'住宿');
  const [date,setDate]=useState(()=>travelToday());
  const [checkout,setCheckout]=useState(()=>offsetDay(date,1));
  const [plan,setPlan]=useState<TripPlan>();
  const [error,setError]=useState('');
  const stay=mode==='住宿',flight=mode==='飞机';
  const label=stay?'查酒店与房价':flight?'查航班与票价':'查车次与票价';
  function changeDate(next:string){
    setDate(next);
    if(canAdvance(next)&&next>=checkout)setCheckout(offsetDay(next,1));
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(disabled||plan||!active)return;
    const fields=new FormData(event.currentTarget);
    const read=(key:string)=>String(fields.get(key)??'').trim();
    const people=Number(read('people')),bag=flight&&fields.has('bag');
    const base={...blankPlan(date),start:'00:00',people};
    if(mode==='住宿'){
      const city=hotelLocation(read('city'))?.city;
      if(!city)return setError('请填写可识别的入住城市，例如大阪或杭州。');
      const rooms=Number(read('rooms'));
      if(rooms>people)return setError('房间数不能超过入住人数。');
      const lodging={city,checkIn:date,checkOut:read('checkout'),rooms,maxNight:null};
      if(!hotelQuery.safeParse({...lodging,people}).success)return setError('请核对入住和退房日期，最多查询 366 晚。');
      setPlan({...base,origin:city,legs:[{...newLeg(read('city')),mode,travel:0,lodging,stay:nightsBetween(date,lodging.checkOut)*1440}]});
      return;
    }
    const from=read('from'),to=read('to');
    if(!from||!to||from===to)return setError('请填写不同的出发地和目的地。');
    if(flight&&(!airportMatch(from)||!airportMatch(to)))return setError('请填写城市、机场全名或机场三字码。');
    if(!flight&&![from,to].every(s=>/^[\p{Script=Han}·]{2,24}$/u.test(s)))return setError('请填写城市或车站中文名。');
    if(!isUpcoming({from,to,mode,date,people,bag},travelToday()))return setError('请选择出发地当地的今天或之后的日期。');
    setPlan({...base,origin:from,legs:[{...newLeg(to),mode,bag}]});
  }
  if(!data.serviceSearch&&!data.hotelSearch)return <p role="status">{uiText('请更新所选主机以启用自动比价。')}</p>;
  return <section className="trip-paper tq-box" aria-label={uiText('比价购票')}>
    <h2>{uiText('比价购票')}</h2>
    <small>{uiText('直接查价，无需创建行程。住宿可填城市和商圈，交通可填城市、机场或车站。')}</small>
    <form className="tq-editor" onSubmit={submit} onChange={()=>{setPlan(undefined);setError('');}}>
      <fieldset disabled={disabled}>
        <div className="tq-fields">
          <label>{uiText('比价类型')}<select value={mode} onChange={e=>setMode(e.target.value as Mode)}>
            {data.serviceSearch&&<><option value="飞机">{uiText('飞机')}</option><option value="高铁">{uiText('高铁')}</option><option value="火车">{uiText('火车')}</option></>}
            {data.hotelSearch&&<option value="住宿">{uiText('住宿')}</option>}
          </select></label>
          {stay?<label key="city">{uiText('入住城市')}<input name="city" required maxLength={36} placeholder={uiText('例如京都四条')}/></label>:<>
            <label>{uiText('出发地')}<input name="from" required maxLength={48} placeholder={flight?uiText('城市、机场或三字码'):uiText('城市或车站')}/></label>
            <label>{uiText('目的地')}<input name="to" required maxLength={48} placeholder={flight?uiText('城市、机场或三字码'):uiText('城市或车站')}/></label>
          </>}
          <label>{stay?uiText('入住日期'):uiText('出发日期')}<input type="date" required min={flight?undefined:travelToday()} max="9999-12-30" value={date} onChange={e=>changeDate(e.target.value)}/></label>
          {stay&&<label>{uiText('退房日期')}<input type="date" name="checkout" required min={canAdvance(date)?offsetDay(date,1):undefined} max="9999-12-31" value={checkout} onChange={e=>setCheckout(e.target.value)}/></label>}
          <label>{uiText('人数')}<input type="number" name="people" min={1} max={99} required defaultValue="1"/></label>
          {stay&&<label>{uiText('房间数')}<input type="number" name="rooms" min={1} max={99} required defaultValue="1"/></label>}
        </div>
        <div className="tq-row">
          {flight&&<label className="tq-check"><input type="checkbox" name="bag"/>{uiText('托运一件 20 kg')}</label>}
          {!plan&&<button type="submit" className="button tq-primary">{uiText(label)}</button>}
        </div>
        {error&&<p role="alert">{uiText(error)}</p>}
      </fieldset>
    </form>
    {plan&&<LiveQuotes plan={plan} index={0} data={data} active={active} disabled={disabled}/>}
  </section>;
}
