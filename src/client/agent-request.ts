import { computerStorageKey } from './computer-scope';
const memory = new Map<string, string>();
async function keyFor(kind: string, body: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)));
  const signature = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  return computerStorageKey(`butler-agent-request:${kind}:${signature}`);
}
/** Retain each ambiguous request independently, including across session switches and reloads. */
export async function agentRequestId(kind: string, body: unknown): Promise<string> {
  const key = await keyFor(kind, body);
  let old = memory.get(key);
  try { old = sessionStorage.getItem(key) ?? old; } catch { /* In-memory fallback. */ }
  if (old && /^[a-f0-9-]{36}$/i.test(old)) return old;
  const id = crypto.randomUUID();
  memory.set(key, id);
  try { sessionStorage.setItem(key, id); } catch { /* In-memory fallback. */ }
  return id;
}
export async function clearAgentRequest(kind: string, body: unknown): Promise<void> {
  const key = await keyFor(kind, body);
  memory.delete(key);
  try { sessionStorage.removeItem(key); } catch { /* Unavailable storage. */ }
}
