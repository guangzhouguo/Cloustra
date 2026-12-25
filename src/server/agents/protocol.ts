import { z } from 'zod';
import { createHash } from 'node:crypto';
export const id = z.string().uuid();
export const requestId = z.string().uuid();
export const text = z.string().trim().min(1).max(16000);
export const sessionInput = z.object({ requestId, title: z.string().trim().min(1).max(100) }).strict();
export const messageInput = z.object({ requestId, text }).strict();
export const handoffInput = z.object({ requestId, sessionId: id, messageId: id, targetSessionId: z.string().min(1).max(200), text,
  intent: z.enum(['ask','delegate','review','summarize','continue']),
  budget: z.object({ maxHops: z.number().int().min(1).max(3).default(2), deadlineMs: z.number().int().min(1000).max(180000).default(180000) }).strict().default({ maxHops: 2, deadlineMs: 180000 }),
}).strict();
export function fault(status: number, message: string) { return Object.assign(new Error(message), { status }); }
export function fingerprint(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
// Only display-safe text leaves the control plane. Never project tool arguments/results or SDK system/reasoning events.
export function safeText(value: string): string {
 return value
  .replace(/-----BEGIN (?:[A-Z0-9 ]*PRIVATE KEY|OPENSSH PRIVATE KEY)-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,'[私钥已隐藏]')
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|xox[baprs]-[A-Za-z0-9-]+|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g,'[凭据已隐藏]')
  .replace(/sk-[A-Za-z0-9_-]+/g,'[密钥已隐藏]').replace(/Bearer\s+[^\s,;]+/gi,'Bearer [已隐藏]')
  .replace(/(https?:\/\/)[^\s/@]+@/gi,'$1[认证信息已隐藏]@')
  .replace(/(?:cookie|set-cookie|api[_-]?key|token|password|secret|pairing[_-]?code|配对码)\s*[:=：]\s*[^\n]+/gi,'[敏感内容已隐藏]')
  .replace(/(?:file:\/\/|~\/|\/Users\/|\/home\/|\/private\/|\/tmp\/|[A-Z]:\\)[^\s"'<>，。]+/gi,'[本机路径已隐藏]').slice(0,64000);
}
export function assertShareable(value: string) { if(safeText(value)!==value)throw fault(400,'选中文本包含疑似凭据或本机路径，请移除后再预览。'); }
