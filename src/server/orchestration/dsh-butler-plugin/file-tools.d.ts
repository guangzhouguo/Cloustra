export interface TaskFileEntry {id:string;name:string;size:number;sha256:string;data:string;extractedText?:string}
export const fileToolDefinitions:{name:string;description:string;parameters:Record<string,unknown>}[];
export const fileToolLimit:number;
export function readTaskFile(entries:TaskFileEntry[],name:string,args:unknown):{files:Pick<TaskFileEntry,'id'|'name'|'size'|'sha256'>[]}|{id:string;name:string;sha256:string;format:string;offset:number;total:number;nextOffset:number|null;content:string};
