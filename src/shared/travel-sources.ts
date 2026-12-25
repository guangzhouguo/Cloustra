export const keyedSources=['amap','baidu','serpapi','fliggy','aviasales','didi','variflight'] as const;
export const travelSourceIds=[...keyedSources,'google','tongcheng','ctrip','qunar','trip','spring','lcc','amapTaxi','tourmindAir','tourmindHotel'] as const;
export type KeyedSource=typeof keyedSources[number];
export type TravelSourceId=typeof travelSourceIds[number];
export type MapChoice='amap'|'baidu'|'off'|'auto';
export type TravelCheck={
  status:'ok'|'partial'|'unconfigured'|'denied'|'limited'|'timeout'|'unavailable'|'empty';
  message:string;checkedAt:string;
};
export type TravelSourceState={
  supported?:readonly TravelSourceId[];revision:string;map:MapChoice;activeMap?:'高德'|'百度';
  keys:Record<KeyedSource,'saved'|'environment'|'missing'>;
  limitedUntil:Partial<Record<TravelSourceId,number>>;
  checks:Partial<Record<TravelSourceId,TravelCheck>>;
};
export type TravelSourceEdit=(
  | {action:'save';id:KeyedSource;key:string}
  | {action:'activateMap';id:'amap'|'baidu';key:string}
  | {action:'remove';id:KeyedSource}
  | {action:'map';map:MapChoice}
  | {action:'test';id:TravelSourceId}
)&{revision:string};
