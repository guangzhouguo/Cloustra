import type {FileManagerPage} from '../shared/file-manager';
import {computerStorageKey} from './computer-scope';
import {subscribeSyncEvents} from './sync-events';

// Invalidate every cached query, including pages and filters that are not open.
// Persist only a random generation scoped to the current computer and account.
const generations=new Map<string,string>();
const key=()=>computerStorageKey('butler:file-manager:deletion');
subscribeSyncEvents('session-deleted','*',()=>{
 const scope=key(),value=crypto.randomUUID();
 try{localStorage.setItem(scope,value);generations.delete(scope);}catch{generations.set(scope,value);}
});
export function catalogGeneration(){
 const scope=key();
 try{return generations.get(scope)??localStorage.getItem(scope)??undefined;}catch{return generations.get(scope);}
}

export function removeFileSession(page:FileManagerPage|null,id:string){
 if(!page)return null;
 const items=page.items.filter(file=>file.threadId!==id);
 const sessions=page.sessions?.filter(session=>session.threadId!==id);
 if(items.length===page.items.length&&sessions?.length===page.sessions?.length)return page;
 // Pagination and counts are no longer authoritative until the next successful read.
 return {...page,sessions,items,total:items.length,nextOffset:null};
}
