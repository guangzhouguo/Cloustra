import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type LeadSkillVersion = 1 | 2 | 3 | 4;
export interface LeadSkillDescriptor { id: 'multi-agent-lead'; version: LeadSkillVersion; sha256: string }
export interface LoadedLeadSkill extends LeadSkillDescriptor { content: string }
const MAX_BYTES = 24 * 1024;
const ASSETS = { 1: 'multi-agent-lead', 2: 'multi-agent-lead-v2', 3: 'multi-agent-lead-v3', 4: 'multi-agent-lead-v4' } as const;
function fail(code: string): never { throw Object.assign(new Error(code), { code }); }

/** Fixed application asset only. Neither caller input nor HOME selects a skill. */
export function loadLeadSkill(version: LeadSkillVersion = 1): LoadedLeadSkill {
  if (version !== 1 && version !== 2 && version !== 3 && version !== 4) fail('LEAD_SKILL_VERSION_UNSUPPORTED');
  return { id: 'multi-agent-lead', version, ...readBundledSkill(ASSETS[version]) };
}

/** Only the signed, application-owned planning instructions are eligible. */
export function loadTravelSkill(): string {
  const { content } = readBundledSkill('cloustra-travel');
  const body = /^---\r?\nname: cloustra-travel\r?\ndescription: [^\r\n]+\r?\n---\r?\n([\s\S]+)$/.exec(content)?.[1].trim();
  if (!body) fail('TRAVEL_SKILL_INVALID');
  return body;
}

function readBundledSkill(asset: typeof ASSETS[LeadSkillVersion] | 'cloustra-travel') {
  const source = fileURLToPath(import.meta.url).endsWith('.ts');
  const base = fileURLToPath(new URL(source ? '../../../' : './', import.meta.url));
  const path = join(base, 'skills', asset, 'SKILL.md');
  let fd: number | undefined;
  try {
    // The worktree root may itself be relocated; its controlled asset path may
    // not redirect through a symlink to some other installed or global skill.
    for (const entry of [join(base, 'skills'), dirname(path), path]) if (lstatSync(entry).isSymbolicLink()) fail('LEAD_SKILL_UNSAFE_ASSET');
    if (realpathSync(dirname(path)) !== join(realpathSync(base), 'skills', asset)) fail('LEAD_SKILL_UNSAFE_ASSET');
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()||stat.nlink!==1) fail('LEAD_SKILL_UNSAFE_ASSET');
    if (stat.size === 0 || stat.size > MAX_BYTES) fail('LEAD_SKILL_SIZE_INVALID');
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = readSync(fd, bytes, count, bytes.length - count, count);
      if (!read) break;
      count += read;
    }
    if (!count || count > MAX_BYTES) fail('LEAD_SKILL_SIZE_INVALID');
    let content: string;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count)); }
    catch { return fail('LEAD_SKILL_ENCODING_INVALID'); }
    if (content.includes('\0')) fail('LEAD_SKILL_ENCODING_INVALID');
    return { sha256: createHash('sha256').update(bytes.subarray(0, count)).digest('hex'), content };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code?.startsWith('LEAD_SKILL_')) throw error;
    return fail(code === 'ENOENT' ? 'LEAD_SKILL_MISSING' : 'LEAD_SKILL_UNREADABLE');
  } finally { if (fd !== undefined) closeSync(fd); }
}

/** A persisted run must retain its exact policy bytes, never silently upgrade. */
export function assertLeadSkill(expected: LeadSkillDescriptor, loaded?: LoadedLeadSkill): LoadedLeadSkill {
  if (!expected || expected.id !== 'multi-agent-lead' || expected.version !== 1 && expected.version !== 2 && expected.version !== 3 && expected.version !== 4
    || typeof expected.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expected.sha256)) fail('LEAD_SKILL_POLICY_MISMATCH');
  const actual = loaded ?? loadLeadSkill(expected.version);
  if (expected.id !== actual.id || expected.version !== actual.version || expected.sha256 !== actual.sha256
    || createHash('sha256').update(actual.content).digest('hex') !== actual.sha256) fail('LEAD_SKILL_POLICY_MISMATCH');
  return actual;
}
