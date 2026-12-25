import atlas from './route-atlas.json';

interface Coordinate {longitude:number;latitude:number}
export interface RoutePlace extends Coordinate {label:string;approximate:boolean}
const places=new Map<string,RoutePlace>();
const cities=new Map<string,RoutePlace>();

function register(label:string,longitude:number,latitude:number,aliases:string[]=[]){
  const value={label,longitude,latitude,approximate:false};
  for(const alias of [label,...aliases])if(alias)places.set(alias,value);
  return value;
}
for(const [city,[longitude,latitude]] of Object.entries(atlas.cities)){
  cities.set(city,register(city,longitude,latitude,[city+'市']));
}
for(const [name,[longitude,latitude]] of Object.entries(atlas.rail)){
  const short=name.slice(0,-1);
  register(name,longitude,latitude,cities.has(short)?[]:[short]);
}
for(const [code,record] of Object.entries(atlas.airports)){
  const name=String(record[0]);
  const aliases=[code];
  if(name){
    aliases.push(name+'国际机场');
    const city=[...cities.keys()].find(city=>name.startsWith(city));
    if(city&&name!==city){
      const short=name.slice(city.length);
      aliases.push(short+'机场',short+'国际机场');
      if(!places.has(name))aliases.push(name);
    }
  }
  register(name?name+'机场':code,Number(record[1]),Number(record[2]),aliases);
}
register('西湖湖滨',120.15574,30.25609,['西湖','杭州西湖','西湖景区','杭州西湖景区','杭州西湖湖滨','西湖音乐喷泉']);

// Never display a made-up pin for a hotel, address or unrecognised place.
// A city-only fallback must remain distinguishable from a resolved stop.
export function routePlace(text:string):RoutePlace|undefined{
  const name=text.trim().toUpperCase().replace(/[\s·]/g,'').replace(/火车站$/,'站');
  const match=places.get(name);
  if(match)return match;
  const city=[...cities.keys()].find(key=>name.startsWith(key)&&/^(?:市|.{0,8}(?:高铁站|站|机场|酒店|区|宾馆|景区))/.test(name.slice(key.length)));
  if(city)return {...cities.get(city)!,approximate:true};
}

export function mapLinks(origin:string,destination:string,mode:'transit'|'driving'|'walking'){
  const start=routePlace(origin),end=routePlace(destination);
  const google=new URL('https://www.google.com/maps/dir/');
  google.search=new URLSearchParams({api:'1',origin,destination,travelmode:mode}).toString();
  // Only send coordinates for accurately resolved place names. For a partial
  // match the original place name must go through the provider's search.
  if(start&&end&&!start.approximate&&!end.approximate){
    const amap=new URL('https://uri.amap.com/navigation');
    const position=(p:RoutePlace)=>[p.longitude,p.latitude,p.label].join(',');
    amap.search=new URLSearchParams({
      from:position(start),to:position(end),coordinate:'wgs84',
      mode:mode==='transit'?'bus':mode==='driving'?'car':'walk',src:'cloustra',callnative:'1',
    }).toString();
    return {primary:amap.href,provider:'高德地图',google:google.href};
  }
  const baidu=new URL('https://api.map.baidu.com/direction');
  baidu.search=new URLSearchParams({origin,destination,mode,output:'html',src:'webapp.cloustra.itinerary'}).toString();
  return {primary:baidu.href,provider:'百度地图',google:google.href};
}

// Same spherical Mercator and scale as the bundled, preprojected vector layer.
function project(place:Coordinate){
  const y=-18000/Math.PI*Math.log(Math.tan((90+place.latitude)*Math.PI/360));
  return {x:place.longitude*100,y};
}

export function fitRoute(points:(RoutePlace|undefined)[],width:number,height:number){
  const projected=points.map(item=>item&&project(item));
  const located=projected.filter((p):p is {x:number;y:number}=>!!p);
  if(!located.length)return;
  const x=located.map(p=>p.x),y=located.map(p=>p.y);
  const x0=Math.min(...x),x1=Math.max(...x),y0=Math.min(...y),y1=Math.max(...y);
  const maxScale=x0===x1&&y0===y1?1.2:14;
  const scale=Math.min((width-60)/Math.max(x1-x0,1),(height-60)/Math.max(y1-y0,1),maxScale);
  const tx=(width-scale*(x0+x1))/2,ty=(height-scale*(y0+y1))/2;
  const locate=({x,y}:{x:number;y:number})=>({x:x*scale+tx,y:y*scale+ty});
  return {tx,ty,scale,points:projected.map(item=>item&&locate(item)),
    nearby:[...cities.values()].map(city=>({...locate(project(city)),label:city.label}))
      .filter(({x,y})=>x>36&&x<width-36&&y>18&&y<height-18)};
}
