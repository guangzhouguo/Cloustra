import {interfaceLanguage, uiText} from './language';
import type { Coverage, TaskRecord } from '../shared/types';

export function bytes(value: number): string {
  if (!Number.isFinite(value)) return uiText('未提供');
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${value} B`;
}
export function dateTime(value: string | null, includeYear = false): string {
  if (!value || Number.isNaN(new Date(value).getTime())) return uiText('时间未提供');
  return new Intl.DateTimeFormat(interfaceLanguage(), { year: includeYear ? 'numeric' : undefined, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));
}
export function quotaPercent(value:number):string {
  return Number.isFinite(value) ? `${Math.round(value*10)/10}%` : uiText('未提供');
}
export function quotaWindowDuration(minutes:number|null):string {
  if(minutes===null || !Number.isFinite(minutes) || minutes<=0)return uiText('周期未提供');
  if(interfaceLanguage()==='en')return minutes%1440===0?`${minutes/1440}d`:minutes%60===0?`${minutes/60}h`:`${minutes}m`;
  if(minutes%1440===0)return `${minutes/1440} 天`;
  if(minutes%60===0)return `${minutes/60} 小时`;
  return `${minutes} 分钟`;
}
export function quotaWindowCaption(minutes:number|null):string {
  return minutes===10080?uiText('周额度'):quotaWindowDuration(minutes);
}
export function quotaResetDate(value:string|null):string|null {
  return value&&Number.isFinite(Date.parse(value))?value:null;
}
export function shortDate(value: string): string {
  if (!value || Number.isNaN(new Date(value).getTime())) return '—';
  return new Intl.DateTimeFormat(interfaceLanguage(), { month: 'numeric', day: 'numeric' }).format(new Date(value));
}
export function duration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  if(interfaceLanguage()==='en')return hours>=24?`${Math.floor(hours/24)}d ${hours%24}h`:`${hours}h ${Math.floor(seconds%3600/60)}m`;
  return hours >= 24 ? `${Math.floor(hours / 24)} 天 ${hours % 24} 小时` : `${hours} 小时 ${Math.floor(seconds % 3600 / 60)} 分钟`;
}
export const coverageNames: Record<Coverage, string> = { complete: '完整历史', partial: '部分历史', visible: '当前可见内容', unknown: '覆盖范围未知' };
export const taskNames: Record<TaskRecord['status'], string> = { queued: '排队中', running: '正在处理', succeeded: '已完成', failed: '失败', cancelled: '已停止', interrupted: '执行中断' };
export function isActive(task: TaskRecord): boolean { return task.status === 'queued' || task.status === 'running'; }
export function taskTone(task: TaskRecord): string { return isActive(task) ? 'active' : task.status === 'failed' ? 'danger' : task.status === 'succeeded' ? '' : 'warning'; }
export function folderName(path: string): string { return path.split('/').filter(Boolean).at(-1) || uiText('未提供项目'); }
export function modelName(model: string): string { return model === 'deepseek-v4-pro' ? 'DeepSeek V4 Pro' : model === 'deepseek-v4-flash' ? 'DeepSeek V4 Flash' : model === 'deepseek-flash' ? 'DeepSeek Flash' : model; }
