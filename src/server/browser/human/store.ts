import {mkdirSync,readFileSync,writeFileSync,renameSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
export interface StoredHumanTask {id:string;openId:string;openHash:string;label:string;sessionId?:string;closed:boolean}
interface State {version:1;secret:string;tasks:StoredHumanTask[]}
/** Private metadata only. Never write input bodies, website URLs, pixels or DOM. */
export class HumanBrowserStore {
 readonly tasks:StoredHumanTask[];private state:State;private path:string;
 constructor(directory:string){
  mkdirSync(directory,{recursive:true,mode:0o700});chmodSync(directory,0o700);this.path=join(directory,'state.json');
  try{this.state=JSON.parse(readFileSync(this.path,'utf8'));if(this.state.version!==1||!Array.isArray(this.state.tasks)||!this.state.secret)throw Error('Invalid handoff store');}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;this.state={version:1,secret:randomBytes(32).toString('hex'),tasks:[]};}
  this.tasks=this.state.tasks;
  // Browser handles belong to the process that opened their tabs.
  // A restart must not attach old handles to restored tabs.
  for(const task of this.tasks)task.closed=true;
  this.save();
 }
 prune(live:(id:string)=>boolean,opening:(id:string)=>boolean){
  for(let i=0;i<this.tasks.length-250;){
   const task=this.tasks[i];
   if(live(task.id)||opening(task.openId))i++;else this.tasks.splice(i,1);
  }
 }
 token(id:string){return createHmac('sha256',this.state.secret).update(id).digest('hex');}
 authorized(id:string,token:string){const expected=Buffer.from(this.token(id)),actual=Buffer.from(token);return actual.length===expected.length&&timingSafeEqual(expected,actual);}
 save(){const temp=this.path+'.tmp';writeFileSync(temp,JSON.stringify(this.state),{mode:0o600});chmodSync(temp,0o600);renameSync(temp,this.path);}
}
