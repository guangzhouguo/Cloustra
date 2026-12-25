import {packChromeWire} from '../../shared/chrome-wire';
import type {ChromeSnapshot,ChromeDelta} from '../../shared/chrome-browser';
export const RESIDENT_TABS={count:3,bytes:12*1024*1024,idleMs:10*60*1000} as const;
const costs=new WeakMap<ChromeSnapshot,number>();
const deltaCosts=new WeakMap<ChromeDelta,{wire:number;memory:number}>();
function deltaCost(delta:ChromeDelta){let cost=deltaCosts.get(delta);if(!cost){cost={wire:JSON.stringify(packChromeWire(delta)).length,memory:JSON.stringify(delta).length*2};deltaCosts.set(delta,cost);}return cost;}
export function chromeDeltaBytes(deltas:ChromeDelta[]){let total=0;for(const delta of deltas)total+=deltaCost(delta).wire;return total;}
export function residentTabCost(snapshot:ChromeSnapshot,deltas:ChromeDelta[]){
 let bytes=costs.get(snapshot);if(bytes===undefined){bytes=JSON.stringify(snapshot).length*2;costs.set(snapshot,bytes);}
 return bytes+deltas.reduce((total,delta)=>total+deltaCost(delta).memory,0);
}

export interface ResidentChromeTab {key:string;tabId:string;snapshot:ChromeSnapshot;deltas:ChromeDelta[]}
