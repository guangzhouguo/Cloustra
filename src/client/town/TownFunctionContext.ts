import {createContext} from 'react';
import type {AppWorkspaceSession} from '../../shared/agent-workspace';
import type {useTownDirectory} from './town-data';

export interface TownFunction {
 label:string;group:string;keywords?:string;run:()=>void;
}
export interface TownAccess {
 hostName?:string;
 directory:ReturnType<typeof useTownDirectory>;
 recent:AppWorkspaceSession|undefined;
 openSession:(session:AppWorkspaceSession)=>void;
 actions:TownFunction[];
 sync:()=>void;
 conflicts:()=>void;
}
export const TownFunctionContext=createContext<TownAccess|null>(null);
export const buildingPurpose:Record<string,string>={
 office:'项目、会话与办公桌',research:'课题、实验与代码',school:'课程与学习项目',library:'文件、资料与同步',
 archive:'已归档的项目与会话','post-office':'邮箱与邮件',
};
