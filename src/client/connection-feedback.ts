import {useEffect,useState} from 'react';

/** Recovery is automatic; only a sustained problem needs to interrupt reading. */
export function useDelayedWarning(problem:boolean,delayMs=8000,owner=typeof document==='undefined'?undefined:document):boolean {
 const [visible,setVisible]=useState(false);
 const [foreground,setForeground]=useState(()=>!owner?.hidden);
 const [wake,setWake]=useState(0);
 useEffect(()=>{
  const window=owner?.defaultView;
  const hide=()=>{setVisible(false);setForeground(false);};
  const show=()=>{setVisible(false);setForeground(!owner?.hidden);setWake(value=>value+1);};
  owner?.addEventListener('visibilitychange',show);window?.addEventListener('pagehide',hide);window?.addEventListener('pageshow',show);
  return()=>{owner?.removeEventListener('visibilitychange',show);window?.removeEventListener('pagehide',hide);window?.removeEventListener('pageshow',show);};
 },[owner]);
 const active=problem&&foreground;
 useEffect(()=>{
  setVisible(false);if(!active)return;
  const timer=setTimeout(()=>setVisible(true),delayMs);
  return()=>clearTimeout(timer);
 },[active,delayMs,wake]);
 return active&&visible;
}
