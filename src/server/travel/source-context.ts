import {AsyncLocalStorage} from 'node:async_hooks';

export const travelKeys={
  amap:'CLOUSTRA_AMAP_KEY',baidu:'CLOUSTRA_BAIDU_MAP_AK',serpapi:'CLOUSTRA_SERPAPI_KEY',
  didi:'CLOUSTRA_DIDI_MCP_KEY',variflight:'CLOUSTRA_VARIFLIGHT_KEY',
  aviasales:'CLOUSTRA_TRAVELPAYOUTS_TOKEN',fliggy:'CLOUSTRA_FLYAI_KEY',
} as const;
type Name=typeof travelKeys[keyof typeof travelKeys]|'CLOUSTRA_MAP_PROVIDER';
export type TravelEnvironment=Partial<Record<Name,string>>;
const current=new AsyncLocalStorage<TravelEnvironment>();
// One immutable snapshot per lookup. Never export the host's keys to process.env or other subprocesses.
export function travelSetting(name:Name){
  const env=current.getStore();
  return (env?env[name]:process.env[name])?.trim();
}
export function withTravelSettings<T>(settings:TravelEnvironment,fn:()=>T){
  return current.run(settings,fn);
}
