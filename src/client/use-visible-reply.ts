import {useEffect} from 'react';
import type {SessionDetail,SessionTurn} from '../shared/types';
import {useSessionAttention} from './use-session-attention';
import {useSessionCompletionVisible} from './useSessionCompletionVisible';
import {appIsForeground} from './app-surface-visibility';

export function useVisibleReply(detail:Pick<SessionDetail,'session'|'coverage'|'latestTurn'|'items'>|null,viewport:HTMLElement|null,active:boolean){
 const attention=useSessionAttention();
 const turn:SessionTurn|null|undefined=detail&&(detail.latestTurn?.status==='completed'?detail.latestTurn:attention.lastCompletion(detail.session));
 // Older hosts omit lastCompletedTurn in their catalog. Reuse only the already-open conversation's detail.
 useEffect(()=>{
  if(active&&detail?.latestTurn?.status==='completed'&&appIsForeground()){
   attention.observe([{...detail.session,latestTurn:detail.latestTurn}],detail.session.updatedAt);
  }
 },[active,attention,detail?.session.id,detail?.session.updatedAt,detail?.latestTurn?.id,detail?.latestTurn?.ordinal]);
 const seen=useSessionCompletionVisible(detail,viewport,active,turn);
 useEffect(()=>{
  if(seen&&detail&&turn&&appIsForeground())attention.markViewed({...detail,latestTurn:turn},true);
 },[attention,seen,detail,turn?.id,turn?.ordinal]);
 return seen;
}
