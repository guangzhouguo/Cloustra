import {onWorkspaceLiveReady,supportsMarketPositionPush,supportsHiddenBuildingsPush,supportsLayoutPush,watchWorkspaceLive} from './workspace-live-client';

export const layoutPushAvailable=supportsLayoutPush;

/** Only an active layout needs a snapshot. Reopening the state channel also
 * supplies a fresh snapshot, including changes made while the page slept. */
export function subscribeLayoutUpdates(name:'town'|'rooms',receive:(value:unknown)=>void){
  let stop:(()=>void)|undefined;
  let retry:ReturnType<typeof setTimeout>|undefined;
  let disposed=false;
  function subscribe(){
    if(disposed||stop||!layoutPushAvailable())return;
    clearTimeout(retry);
    stop=watchWorkspaceLive({kind:'layout',name,...(name==='town'&&supportsHiddenBuildingsPush()?{hiddenBuildings:true}:{}),...(name==='town'&&supportsMarketPositionPush()?{marketPosition:true}:{})},'initial',event=>{
      const {value}=event as {value:unknown};
      if(!value)throw Error('Missing layout snapshot');
      receive(value);
    },()=>{
      stop=undefined;
      if(disposed)return;
      receive(undefined);
      // A single watch can expire while other subscribers remain connected.
      if(layoutPushAvailable())retry=setTimeout(subscribe,3000);
    });
  }
  const ready=onWorkspaceLiveReady(subscribe,'state');
  subscribe();
  return ()=>{disposed=true;clearTimeout(retry);ready();stop?.();};
}
