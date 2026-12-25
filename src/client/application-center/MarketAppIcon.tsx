import {Icon,type IconName} from '../icons';
import type {ApplicationPlugin} from './plugin';

const icons:Record<string,IconName>={ledger:'book',reminders:'activity',claims:'folder',yearbook:'library',collections:'book',itinerary:'itinerary',browser:'compass',conference:'chat',files:'folder',mail:'inbox',onlyoffice:'apps',script:'terminal',spaces:'panel'};

export function MarketAppIcon({app}:{app:ApplicationPlugin}){
  const icon=icons[app.id];
  return <span className="market-mark" aria-hidden="true">{icon?<Icon name={icon} size={21}/>:app.mark}</span>;
}
