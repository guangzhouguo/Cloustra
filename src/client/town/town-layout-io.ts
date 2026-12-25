import {supportsHiddenBuildingsPush,supportsMarketPositionPush} from '../workspace-live-client';
import {apiGet,apiPost,ApiResponseError} from '../api';
import {townSnapshotForClient,roomSnapshotForClient} from '../../shared/town-layout-compat';
import type {TownLayout,TownLayoutSnapshot} from '../../shared/town-layout';
import type {RoomLayout,RoomAnchors,RoomLayoutSnapshot} from '../../shared/town-room-layout';

/** Probe with a read only. A failed mutation must never be retried on another contract. */
function negotiatedIO<Snapshot,Write>(path:string,query:string,project:(value:Write)=>Write,market=false){
 const legacy=path+'?'+query,postal=legacy+'&postOffice=true';
 const contracts=[
  ...(market?[{url:postal+'&marketPosition=true&hiddenBuildings=true',postal:true,market:true},{url:postal+'&marketPosition=true',postal:true,market:true}]:[]),
  {url:postal,postal:true,market:false},{url:legacy,postal:false,market:false},
 ];
 let selected=0,negotiated=false;
 const read=async(signal?:AbortSignal):Promise<Snapshot>=>{
  for(let index=selected;;index++){
   try{
    const snapshot=await apiGet<Snapshot>(contracts[index].url,signal,10000);
    selected=index;negotiated=true;return snapshot;
   }catch(error){
    if(!(error instanceof ApiResponseError)||error.status!==400||signal?.aborted||index===contracts.length-1)throw error;
   }
  }
 };
 return {
  acceptPush(){
   if(market)selected=supportsHiddenBuildingsPush()?0:supportsMarketPositionPush()?1:2;
   negotiated=true;
  },
  get postOfficeSupported(){return negotiated?contracts[selected].postal:undefined;},
  get hiddenBuildingsSupported(){return negotiated&&market&&selected===0;},
  get marketPositionSupported(){return negotiated&&contracts[selected].market;},
  read,async write(value:Write,signal?:AbortSignal):Promise<Snapshot>{
   if(!negotiated)await read(signal);
   return apiPost<Snapshot>(contracts[selected].url,project(value),10000,signal);
  }
 };
}
export function createTownLayoutIO(){
 const project=(layout:TownLayout):TownLayout=>townSnapshotForClient({revision:0,layout},true,io.postOfficeSupported!==false,io.marketPositionSupported,io.hiddenBuildingsSupported).layout!;
 const io=negotiatedIO<TownLayoutSnapshot,{revision:number;layout:TownLayout}>('/api/workspace/town-layout','buildings=true',value=>({...value,layout:project(value.layout)}),true);
 return Object.assign(io,{project});
}
export function createTownRoomLayoutIO(buildings:()=>TownLayout['buildings']){
 const project=(layout:RoomLayout):RoomLayout=>io.postOfficeSupported===false?roomSnapshotForClient({revision:0,layout},true,false,false,buildings()).layout:layout;
 const projectAnchors=(anchors:RoomAnchors):RoomAnchors=>io.postOfficeSupported===false?roomSnapshotForClient({revision:0,layout:{},anchors},true,true,false,buildings()).anchors!:anchors;
 const io=negotiatedIO<RoomLayoutSnapshot,RoomLayoutSnapshot>('/api/workspace/town-room-layout','anchors=true&buildings=true',value=>({revision:value.revision,layout:project(value.layout)}));
 return Object.assign(io,{project,projectAnchors});
}
