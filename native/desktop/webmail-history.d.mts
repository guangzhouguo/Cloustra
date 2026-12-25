interface HistoryPage {
 state:string;rows:{key:string}[];address?:string;folder?:string;next?:boolean;previous?:boolean;
 total?:number;scroll?:{top:number;max:number;step:number};
}
export const webmailPageSize:20;
export function createWebmailHistory():{
 accept<T extends HistoryPage>(raw:T):{snapshot:T&{hasMore?:boolean};advance?:number};
 reset():void;
 pause():void;
 requestMore():boolean;
 limit():number;
 position(key:string):number|undefined;
};
