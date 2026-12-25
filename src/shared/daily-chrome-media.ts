import {z} from 'zod';
export const DAILY_MEDIA_MIMES=['video/mp4;codecs="avc1.42001E,mp4a.40.2"','video/webm;codecs=vp8,opus'] as const;
const uuid=z.string().uuid(),cursor=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const dailyMediaControlSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('play')}).strict(),z.object({kind:z.literal('pause')}).strict(),
 z.object({kind:z.literal('seek'),time:z.number().finite().nonnegative().max(604800)}).strict(),
]);
export const dailyMediaNativeSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('list')}).strict(),
 z.object({kind:z.literal('start'),id:uuid,requestId:uuid,mime:z.enum(DAILY_MEDIA_MIMES)}).strict(),
 z.object({kind:z.literal('read'),id:uuid,streamId:uuid,cursor}).strict(),
 z.object({kind:z.literal('control'),id:uuid,seq:cursor.refine(n=>n>0),action:dailyMediaControlSchema}).strict(),
 z.object({kind:z.literal('stop'),id:uuid,streamId:uuid}).strict(),
]);
export type DailyMediaNativeAction=z.infer<typeof dailyMediaNativeSchema>;
export interface DailyMediaState {lastSeq?:number;id:string;kind:'video'|'audio';title:string;time:number;duration:number;paused:boolean;ready:number;width:number;height:number}
export interface DailyMediaItem extends DailyMediaState {elementId?:string;resourceId?:string;mime?:string;size?:number}
export interface DailyMediaStart {original?:boolean;startTime?:number;tracks?:Array<{id:number;mime:string}>;streamId:string;mime:string;state:DailyMediaState}
export interface DailyMediaPage {streamId:string;cursor:number;parts:Array<{cursor:number;data:string;append?:number;final?:boolean;mime?:string;track?:number;offset?:number;mode?:AppendMode;start?:number;end?:number|null}>;ended?:boolean;tracks?:Array<{id:number;mime:string;active?:boolean}>;state:DailyMediaState;reset?:boolean}
