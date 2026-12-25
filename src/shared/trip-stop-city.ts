import {airportMatch} from './trip-airports.js';
import {providerIds} from './trip-hotel-cities.js';

// A bare municipality is not a boarding point. Only reduce exact names from
// the mainland directory; never collapse a district, street, gate or hotel.
export function stopCity(input:string){
  const raw=input.normalize('NFKC').replace(/\s+/gu,'');
  const city=raw.replace(/(?:市中心|市区|城区|市)$/u,'');
  return city&&!/(?:自治州|盟|地区)$/u.test(city)&&providerIds(city)?.tongcheng?city:undefined;
}

const railCities=new Map([['汉口站','武汉'],['武昌站','武汉'],['福田站','深圳']]);
export const transportName=(value:string)=>value.normalize('NFKC').replace(/\s+/gu,'').replace(/\(地铁站\)$/u,'').replace(/(?:火车)?站$/u,'');

export function cityHubQuery(address:string,other:string){
  const city=stopCity(address);
  if(!city)return;
  const port=airportMatch(other);
  if(port){
    // Compare the metro area, but require a specific airport on a multi-airport route.
    if(!port.airport||port.city!==airportMatch(city)?.city)return;
    return {city:city+'市',airport:port.airport,exclude:''};
  }
  const station=other.normalize('NFKC').trim();
  const name=station.startsWith(city+'市')?station.slice(city.length+1):station;
  const suffix=name.startsWith(city)?name.slice(city.length):'';
  if(!/^(?:[东西南北]|东北|西北|东南|西南|虹桥|浦东)?(?:高铁|火车)?站$/u.test(suffix)&&
    railCities.get(name)!==city)return;
  return {city:city+'市',airport:undefined,exclude:transportName(name)};
}

export function cityStopReason(city:string,endpoint:'from'|'to',candidates:boolean){
  return (endpoint==='from'?'起点':'终点')+'仅指定了'+city+'。请'+(candidates?'选择实际使用的车站或':'')+'填写具体地点后重查。';
}
