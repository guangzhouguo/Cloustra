import {readConfig,runTransaction,waitAndInstall} from './transaction.mjs';

try{
 const [action,path,...extra]=process.argv.slice(2);
 if(!['apply','recover','wait'].includes(action)||!path||extra.length)throw Error('Expected apply, recover or wait and a private transaction config');
 const config=await readConfig(path);
 const result=await(action==='wait'?waitAndInstall(config):runTransaction(config,{recover:action==='recover'}));
 console.log(JSON.stringify({phase:result.phase,error:result.error??''}));
 process.exitCode=result.phase==='committed'?0:2;
}catch(error){console.error(error.message);process.exitCode=error.code==='UPDATER_BUSY'?75:1;}
