import {computerStorageKey,isPairedRoomAccess} from '../computer-scope';
import {isMapPin,amapLocation} from '../../shared/trip-map-pin';
import {hotelLabel} from '../../shared/trip-hotels';
import {stopCity} from '../../shared/trip-stop-city';

export type SavedStop={name:string;place:string};
export const stopLimit=24;
const event='cloustra:travel-stops';
const normalized=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/gu,' ');
function valid(value:unknown):value is string{
  return typeof value==='string'&&value.trim().length>0&&value.length<=100&&!/[<>\p{Cc}]/u.test(value);
}
export function stopKey(archive?:string){
  if(!archive||!/^[a-f0-9]{64}$/.test(archive)||isPairedRoomAccess())return;
  return computerStorageKey('cloustra.travel.stops.v1.'+archive);
}
export function stopName(raw:string,hotel?:string){
  // The selected branch is a distinct place. Never associate “市区酒店”
  // with the first offer across different searches.
  const name=normalized(hotel?hotelLabel(hotel):raw);
  if(!valid(name)||isMapPin(name)||/^(?:酒店|宾馆|机场|车站|火车站|地铁站|公交站|住宿|市区|市中心)$|(?:市区|附近|市中心)酒店$/u.test(name))return '';
  return name;
}
// Reuse an explicit choice for “武汉” and “武汉市”, but never carry it
// into an address, hotel, district or station merely sharing the prefix.
export function sameStop(a:string,b:string){
  if(a===b)return !!a;
  const city=stopCity(a);
  return !!city&&[a,b].every(name=>normalized(name).replace(/市$/u,'')===city);
}
export function stopList(raw:string|null):SavedStop[]{
  if(!raw||raw.length>20000)return [];
  try{
    const data:unknown=JSON.parse(raw);
    if(!Array.isArray(data))return [];
    return data.filter(r=>r&&valid(r.name)&&stopName(r.name)===r.name&&valid(r.place)&&r.name!==r.place&&
      (!isMapPin(r.place)||amapLocation(r.place))).slice(0,stopLimit).map(({name,place})=>({name,place}));
  }catch{return [];}
}
export function readStops(key?:string){
  if(!key)return null;
  try{return localStorage.getItem(key);}catch{return null;}
}
export function watchStops(refresh:()=>void){
  window.addEventListener('storage',refresh);
  window.addEventListener(event,refresh);
  return ()=>{window.removeEventListener('storage',refresh);window.removeEventListener(event,refresh);};
}
export function changeStop(archive:string|undefined,key:string|undefined,name:string,place?:string){
  if(!key||stopKey(archive)!==key||!name||stopName(name)!==name)return false;
  if(place!==undefined&&(!valid(place)||place===name||isMapPin(place)&&!amapLocation(place)))return false;
  try{
    const items=stopList(localStorage.getItem(key)).filter(r=>r.name!==name);
    if(place)items.unshift({name,place});
    if(items.length)localStorage.setItem(key,JSON.stringify(items.slice(0,stopLimit)));
    else localStorage.removeItem(key);
    window.dispatchEvent(new Event(event));
    return true;
  }catch{return false;}
}
