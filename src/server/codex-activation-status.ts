import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

const messages:Record<string,string>={
  'waiting-for-exit':'自动接通流程已就绪。请完全退出当前 Codex（⌘Q）；随后会自动重新打开并验证「日常」会话。',
  starting:'Codex 已退出，正在启动会话连接并重新打开 Codex。',
  'waiting-for-bridge':'正在核对 Codex 与云舱的连接。',
  submitting:'连接已建立，正在向「nrpy-main → 日常」发送验收消息「你好」。',
  'waiting-for-reply':'验收消息已提交，正在等待原 Codex 会话回复并同步回云舱。',
  verified:'已核对「日常」原会话的消息和回复，双向收发验证通过。',
  failed:'自动接通未完成。需要查看本次验收结果后继续处理。',
  'delivery-unknown':'验收消息的送达情况尚未确定；正在保留原发送编号，不会自动重复发送。',
};

/** Expose only setup progress, never a process command, credential or conversation body. */
export async function readActivationStatus(dataDir:string) {
  let file;
  try {
    file=await open(join(dataDir,'codex-activation-progress.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>16384||(stat.mode&0o077)!==0||stat.uid!==process.getuid?.())throw new Error('Invalid progress file');
    const raw=JSON.parse(await file.readFile('utf8')) as Record<string,unknown>;
    if(raw.version!==1||typeof raw.phase!=='string'||!Object.hasOwn(messages,raw.phase))throw new Error('Invalid progress');
    return {phase:raw.phase,message:messages[raw.phase],updatedAt:typeof raw.updatedAt==='string'?raw.updatedAt:null};
  } catch(error) {
    if((error as NodeJS.ErrnoException).code==='ENOENT')return {phase:'idle',message:'',updatedAt:null};
    return {phase:'unavailable',message:'自动接通进度暂时不可读取。',updatedAt:null};
  } finally {await file?.close();}
}
