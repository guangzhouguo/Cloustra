import {IndexedDbRoutingJournal} from '../routing-journal';
import {computerStorageKey} from '../computer-scope';
import {planHtn,type Brief,type Receipt} from './planner';

export interface SavedPlan {id:string;brief:Brief;receipts:Receipt[];created:number;tasks?:{step:string;id:string}[]}
const db = new IndexedDbRoutingJournal(undefined,'butler-htn-v1');
export const planStorageKey = () => computerStorageKey('htn:plans');
function rows(value:unknown):SavedPlan[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error('计划记录无法读取。');
  return value as SavedPlan[];
}
export async function readPlans(key:string) {return rows(await db.read(key));}
export async function savePlan(key:string,brief:Brief,receipts:Receipt[]) {
  planHtn(brief,receipts);
  const row = {id:crypto.randomUUID(),brief,receipts,created:Date.now()};
  await db.transact(key,current => ({value:[row,...rows(current)],result:null}));
  return row.id;
}
export async function recordStep(key:string,id:string,receipt:Receipt) {
  await db.transact(key,current => {
    const all=rows(current), row=all.find(v=>v.id===id);
    if (!row) throw Error('找不到这份计划。');
    const receipts=[...row.receipts,receipt];
    planHtn(row.brief,receipts); // Check the current revision within the same write transaction.
    return {value:all.map(v=>v.id===id?{...row,receipts}:v),result:null};
  });
}

export async function linkStepTask(key:string,id:string,step:string,taskId:string) {
  await db.transact(key,current=>{
    const all=rows(current), row=all.find(v=>v.id===id);
    if (!row) throw Error('计划不存在');
    const plan=planHtn(row.brief,row.receipts);
    if (plan.next!==step && !plan.history.some(h=>h.receipt.step===step)) throw Error('步骤已变化');
    const tasks=row.tasks??[];
    return {value:all.map(v=>v.id===id?{...row,tasks:tasks.some(t=>t.id===taskId)?tasks:[...tasks,{step,id:taskId}]}:v),result:null};
  });
}
