import {delegatedOperation,type DelegationRequest} from '../../shared/credential-control.js';
import {credentialRecord,type CredentialRecord,type SshResult} from '../../shared/credential-vault.js';
import {posixCredentialSsh} from './linux-ssh.js';
import {windowsCredentialSsh} from './windows.js';
import {windowsCredentialApi as fixedCredentialApi} from './windows-api.js';

// The caller consumes the signed one-use grant before decrypting this record.
// Do not look up its ID in the host vault, even on a transport failure.
export async function executePersonal(record:CredentialRecord,operation:DelegationRequest['operation']):Promise<SshResult|{ok:boolean;status:number;body:string}>{
 const credential=credentialRecord.safeParse(record),action=delegatedOperation.safeParse(operation);
 if(!credential.success||!credential.data.agentEnabled||!action.success||action.data.kind!==credential.data.kind)
  throw Error('个人密码串条目未启用或操作不匹配。');
 try{
  if(action.data.kind==='api')return await fixedCredentialApi(credential.data,action.data.operation);
  const ssh=process.platform==='win32'?windowsCredentialSsh:posixCredentialSsh;
  const result=await ssh(credential.data,action.data.command);
  // A short password replaced many times can expand the redacted output.
  if(Buffer.byteLength(result.stdout)+Buffer.byteLength(result.stderr)>65536)
   return {ok:false,exitCode:result.exitCode,stdout:'',stderr:'SSH 输出超过限制，执行结果未确认。',uncertain:true,truncated:true};
  return result;
 }catch{
  // Network and header validation errors may contain the original value.
  throw Error('代用结果未确认，请核对使用记录。不会自动重试。');
 }finally{credential.data.password='';}
}
