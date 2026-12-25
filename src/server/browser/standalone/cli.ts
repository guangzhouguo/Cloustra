import {resolve} from 'node:path';
import {requestBrowserControl,type BrowserControlCommand} from './runtime.js';

export async function browserCli(args:string[]){
 const index=args.indexOf('--data-dir'),dataDir=index>=0?args[index+1]:process.env.MAC_BUTLER_DATA_DIR;
 const command=(index<0?args:args.filter((_value,i)=>i!==index&&i!==index+1))[0];
 if(!dataDir||!['start','status','stop'].includes(command??''))throw Error('Usage: butler-browser --data-dir <host-data-directory> start|status|stop');
 return requestBrowserControl(resolve(dataDir),command as BrowserControlCommand);
}
