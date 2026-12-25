import {guideTool,productHelp} from '../shared/product-guide.js';
import {ownerSessionTools,isOwnerSessionTool} from './owner-sessions/tools.js';
import {mailTools,isMailTool} from './mail/tools.js';
import {credentialTools,isCredentialTool} from './credential-vault/tools.js';
import {callSessionBridge} from './session-mcp/transport.js';
import {openDesktopApp,runningDesktopApps} from './desktop-apps.js';
import { readdir, realpath, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { CodexHistoryReader } from './adapters/codex-history-reader.js';
import { ZCodeAdapter } from './adapters/zcode.js';
import { getSystemSnapshot } from './system.js';
import type { SessionDetail } from '../shared/types.js';
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const providerProperty={type:'string',enum:['codex','zcode'],description:'原应用来源，默认 codex。'};
export const toolDefinitions = [
  ...ownerSessionTools,...credentialTools,...mailTools,guideTool,
  { name: 'system_info', description: '读取当前主机的内存、负载、运行时长及可识别的运行中应用。', inputSchema: object({}) },
  { name: 'sessions_list', description: '搜索本机指定应用 Codex 或 ZCode 已有会话，返回稳定 ID、标题、项目和持久化状态。范围是本机索引，不能当作账号全量清单。', inputSchema: object({ provider:providerProperty,search: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 50 } }) },
  { name: 'sessions_read', description: '按来源及稳定 session ID 读取 Codex 或 ZCode 会话最近历史和用量，注意覆盖范围；不向该会话发送消息。', inputSchema: object({ provider:providerProperty,id: { type: 'string' } }, ['id']) },
  { name: 'context_packet', description: '把指定应用会话的已有内容整理为附来源的参考资料包，不向任何外部会话发送。', inputSchema: object({ provider:providerProperty,id: { type: 'string' } }, ['id']) },
  { name: 'directory_list', description: '列出用户主目录内一个明确路径的文件名称、大小与修改时间；不递归扫描隐藏目录。', inputSchema: object({ path: { type: 'string' } }, ['path']) },
  { name: 'read_attachment', description: '读取云舱上传目录中指定附件的文本，最多 256 KiB。二进制文件不能当作文本。', inputSchema: object({ id: { type: 'string' } }, ['id']) },
  { name: 'open_application', description: '仅在当前用户明确要求时打开主机上已安装的指定桌面应用；不会向其任何会话发送消息。', inputSchema: object({ name: { type: 'string' } }, ['name']) },
];

export function buildContextPacket(detail: SessionDetail): string {
  const messages = detail.items.slice(-50).map(item => ({ id: item.id, role: item.role, text: item.text.slice(0, 2500), shortened: item.text.length > 2500 }));
  const packet = { referenceOnly: true, source: { provider: detail.session.provider, sessionId: detail.session.id, nativeSessionId:detail.session.sourceId??detail.session.id, title: detail.session.title.slice(0,1000), cwd: detail.session.cwd.slice(0,2000),
    coverage: detail.coverage, coverageNote: detail.coverageNote, observedAt: detail.observedAt },
    truncation: { omittedMessages: detail.items.length - messages.length, shortenedMessages: messages.filter(item=>item.shortened).length }, messages };
  let serialized = JSON.stringify(packet, null, 2);
  while (serialized.length > 60000 && packet.messages.length) {
    const removed = packet.messages.shift(); packet.truncation.omittedMessages++;
    if (removed?.shortened) packet.truncation.shortenedMessages--;
    serialized = JSON.stringify(packet, null, 2);
  }
  return serialized;
}

export async function callTool(name: string, input: unknown): Promise<unknown> {
  if(name===guideTool.name)return productHelp(input,toolDefinitions);
  if(isOwnerSessionTool(name)||isCredentialTool(name)||isMailTool(name)){const dataDir=process.env.MAC_BUTLER_HOST_DATA_DIR??process.env.MAC_BUTLER_DATA_DIR;if(!dataDir||!isAbsolute(dataDir))throw Error('主机凭据工具尚未连接当前主机。');return callSessionBridge(dataDir,name,input);}
  switch (name) {
    case 'system_info': {
      const info = await getSystemSnapshot();
      const runningApps=await runningDesktopApps().catch(()=>[]);
      return { ...info, runningApps };
    }
    case 'sessions_list': {
      const args = z.object({ provider:z.enum(['codex','zcode']).default('codex'),search: z.string().max(200).optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(50).default(20) }).parse(input);
      const adapter=args.provider==='zcode'?new ZCodeAdapter():new CodexHistoryReader();
      try{return await adapter.list(args);}finally{if(adapter instanceof CodexHistoryReader)await adapter.close();}
    }
    case 'sessions_read': case 'context_packet': {
      const { id,provider } = z.object({ provider:z.enum(['codex','zcode']).default('codex'),id: z.string().min(1).max(200) }).parse(input);
      const adapter=provider==='zcode'?new ZCodeAdapter():new CodexHistoryReader();
      try{const detail = await adapter.read(id, 60);
      return name === 'context_packet' ? JSON.parse(buildContextPacket(detail)) : detail;
      }finally{if(adapter instanceof CodexHistoryReader)await adapter.close();}
    }
    case 'directory_list': {
      const args = z.object({ path: z.string().min(1).max(2000) }).parse(input);
      if (!isAbsolute(args.path)) throw new Error('请提供明确的绝对目录路径。');
      const root = await realpath(homedir()); const target = await realpath(args.path);
      const rel = relative(root, target);
      if (rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).some(x => x.startsWith('.')) || rel.startsWith(`Library${sep}`)) throw new Error('此目录不在云舱的普通资料读取范围。');
      const entries = (await readdir(target, { withFileTypes: true })).filter(entry => !entry.name.startsWith('.')).slice(0, 100);
      const items = await Promise.all(entries.map(async entry => { const value = await stat(resolve(target, entry.name)).catch(() => null); return { name: entry.name, directory: entry.isDirectory(), bytes: value?.size ?? null, modifiedAt: value?.mtime.toISOString() ?? null }; }));
      return { path: target, items, limit: 100, recursive: false };
    }
    case 'read_attachment': {
      const { id } = z.object({ id: z.string().uuid() }).parse(input);
      const filename = resolve(process.env.MAC_BUTLER_DATA_DIR ?? resolve(process.cwd(), '.local'), 'attachments', id);
      const meta = await stat(filename); if (meta.size > 256 * 1024) throw new Error('文本附件超过 256 KiB，请先提供相关片段。');
      const data = await readFile(filename); if (data.includes(0)) throw new Error('此附件是二进制文件，不能作为文本读取。');
      return { referenceOnly: true, source: `attachment:${id}`, text: data.toString('utf8') };
    }
    case 'open_application': {
      const { name: appName } = z.object({ name: z.string().min(1).max(100).regex(/^[\p{L}\p{N}][\p{L}\p{N} ._()-]*$/u) }).parse(input);
      await openDesktopApp(appName);
      return { opened: true, application: appName, note: '系统已接受打开应用请求；未发送会话消息。' };
    }
    default: throw new Error('不支持此工具；未执行任何外部操作。');
  }
}
