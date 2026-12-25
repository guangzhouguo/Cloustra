// Amap's picker gives GCJ-02 longitude first. Keep a provider tag on a
// saved point so it cannot be reinterpreted by another map or geocoder.
const clean=(s:string)=>s.normalize('NFKC').trim();
export function isMapPin(s:string){
  return /高德坐标|^[-+]?\d+(?:\.\d+)?\s*,\s*[-+]?\d+|\d{1,3}\.\d+\s*,\s*[-+]?\d{1,3}\.\d+/u.test(clean(s));
}
export function amapLocation(s:string){
  const text=clean(s);
  const pair=text.match(/^高德坐标\(([^()]+)\)$/u)?.[1]??text;
  const parts=pair.match(/^(\d{2,3}\.\d{1,6})\s*,\s*(\d{1,2}\.\d{1,6})$/u);
  if(!parts)return;
  const lng=Number(parts[1]),lat=Number(parts[2]);
  // Coarse input sanity check only. The reverse geocoder must verify the city.
  if(lng<73||lng>136||lat<3||lat>54)return;
  return parts[1]+','+parts[2];
}
export function mapInput(value:string){
  const location=amapLocation(value);
  return location?'高德坐标('+location+')':value.trim()||undefined;
}
export function pinProblem(value:string,enabled:boolean){
  if(!isMapPin(value))return;
  if(!enabled)return '当前来源不支持高德坐标，请改填具体地名，或切换至支持选点的高德地图。';
  if(!amapLocation(value))return '请按经度、纬度的顺序输入高德坐标，每项保留 1 至 6 位小数。';
}
