import {workspaceResource} from './workspace-resource';
import {useEffect,useState} from 'react';
import {computerStorageKey} from './computer-scope';
import {apiGet,apiPost,errorText,getAccessMode,directSelected,getAccessSignal} from './api';
import type {FriendsView,FriendTask} from '../shared/friends';
export const friendStatus:Record<FriendTask['status'],string>={running:'进行中',completed:'本轮执行结束',answered:'已回复 · 未执行工具',review:'本轮结束 · 有失败操作',failed:'失败',stopped:'已停止',interrupted:'已中断',unknown:'结果待确认'};
async function readFriends(signal:AbortSignal){const data=await apiGet<FriendsView>('/api/friends',signal);if(!data?.self||!Array.isArray(data.friends)||!Array.isArray(data.messages)||!Array.isArray(data.tasks))throw Error('当前主机尚未提供好友功能，请更新云舱后重试。');return data;}
export function useFriends(){
 const [data,setData]=useState<FriendsView|null>(null),[error,setError]=useState('');
 const scope=computerStorageKey('friends:'+getAccessMode()+':'+directSelected()),access=getAccessSignal();
 useEffect(()=>{
  setData(null);setError('');
  const reader=workspaceResource('friends',readFriends,3000);
  return reader.subscribe(value=>{setData(value);setError('');},e=>setError(errorText(e)));
 },[scope,access]);
 const refresh=()=>workspaceResource('friends',readFriends,3000).refresh();
 return {data,error,refresh};
}
export const friendPost=<T=unknown>(path:string,body:unknown)=>apiPost<T>('/api/friends'+path,body);
