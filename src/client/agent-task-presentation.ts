export interface AgentTaskPresentation {
 presentation?:'create'|'detail';
 taskId?:string;
 refreshKey?:number;
 readOnly?:boolean;
 /** Lifecycle actions belong to the parent; native reconciliation remains available. */
 managed?:boolean;
 onCreated?:(id:string)=>void;
 onChanged?:()=>void;
}
