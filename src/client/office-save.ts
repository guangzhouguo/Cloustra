import {useLayoutEffect,useRef} from 'react';

export type OfficeSave=()=>Promise<boolean>;
export type RegisterOfficeSave=(save:OfficeSave|null)=>void;

/** A close request uses the live editor's save operation and awaits its receipt. */
export function useOfficeSave(save:OfficeSave,register?:RegisterOfficeSave){
 const current=useRef(save);current.current=save;
 useLayoutEffect(()=>{if(!register)return;register(()=>current.current());return()=>register(null);},[register]);
}
