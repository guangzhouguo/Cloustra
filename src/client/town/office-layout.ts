import {defaultOfficeBounds} from '../../shared/town-layout';
import type {OfficeBounds} from '../../shared/town-layout';
export type {OfficeBounds} from '../../shared/town-layout';
export function normalizeOfficeBounds(raw:unknown):OfficeBounds|null {
 if(!raw||typeof raw!=='object')return null;
 const r=raw as OfficeBounds;if(![r.x,r.y,r.width,r.height].every(n=>typeof n==='number'&&Number.isFinite(n)))return null;
 return {x:Math.round(Math.max(0,Math.min(100000,r.x))),y:Math.round(Math.max(0,Math.min(100000,r.y))),width:Math.round(Math.max(320,Math.min(4000,r.width))),height:Math.round(Math.max(360,Math.min(4000,r.height)))};
}
export function officeBounds(layout:{positions?:Record<string,OfficeBounds>},id:string,index:number,viewportWidth:number):OfficeBounds {
 const saved=normalizeOfficeBounds(layout.positions?.[id]);if(saved)return saved;
 return defaultOfficeBounds(index,viewportWidth);
}
