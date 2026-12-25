import type {WorkspaceStore} from '../agent-workspace.js';
import {MailError} from './errors.js';
/** Accept legacy App IDs, but hand the native/file identity to M's own admission checks. */
export function resolveMailImportTarget(workspace:Pick<WorkspaceStore,'getSession'>,id:string):string{
 const session=workspace.getSession(id);
 if(!session)return id; // Native Codex / Codex Server IDs are validated by UwDocuments.
 if(session.archived||session.agent!=='codex'||!session.nativeThreadId)throw new MailError('此会话尚不支持存入 M，请选择已绑定 Codex 或 Codex Server 的会话。',409);
 return session.nativeThreadId;
}
