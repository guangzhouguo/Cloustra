import {execFile, fork} from 'node:child_process';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectLegacyWord, legacyOfficeSandbox} from './uw/legacy-office.js';
import {convertOfficeToPdf} from './uw/office-preview.js';

export const embeddedSignatureByteLimit = 8 * 1024 * 1024;
export type EmbeddedSignatureResult = {
  status: 'matched' | 'unconfirmed' | 'unsupported';
  level: 'none' | 'person' | 'person_and_signature' | 'signature_image_clue';
  limited: boolean;
  reason?: 'size' | 'unreadable' | 'runtime' | 'legacy_format' | 'budget' | 'cancelled' | 'format';
  unit?: 'page' | 'paragraph';
  location?: number;
};

type Input = {data: Buffer; format: 'pdf' | 'docx' | 'doc'; person: string; signal: AbortSignal};
function unavailable(reason: EmbeddedSignatureResult['reason']): EmbeddedSignatureResult {
  return {status: 'unsupported', level: 'none', limited: true, reason};
}

// Isolate decompression and document parsers from the server event loop. Each worker sees
// only the previously authorized bytes and reports enums and a location over private IPC.
async function inspectModern(data: Buffer, format: 'pdf' | 'docx' | 'legacy_text', person: string, signal: AbortSignal) {
  if (signal.aborted) return unavailable('cancelled');
  const source = import.meta.url.endsWith('.ts');
  const worker = new URL('./file-search-embedded-worker.' + (source ? 'ts' : 'js'), import.meta.url);
  return new Promise<EmbeddedSignatureResult>(resolve => {
    const child = fork(fileURLToPath(worker), [], {
      execArgv: [...(source ? ['--import', import.meta.resolve('tsx')] : []), '--max-old-space-size=256', '--max-semi-space-size=8'],
      env: {ELECTRON_RUN_AS_NODE: '1', PATH: process.env.PATH},
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
    });
    let settled = false;
    const finish = (value: EmbeddedSignatureResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      clearTimeout(timer);
      child.kill('SIGKILL');
      resolve(value);
    };
    const abort = () => finish(unavailable('cancelled'));
    const timer = setTimeout(() => finish(unavailable('budget')), 4500);
    signal.addEventListener('abort', abort, {once: true});
    child.once('error', () => finish(unavailable('runtime')));
    child.once('exit', (_code, cause) => finish(unavailable(cause === 'SIGABRT' ? 'budget' : 'unreadable')));
    child.once('message', result => finish(result as EmbeddedSignatureResult));
    if (signal.aborted) abort();
    else child.send({data, format, person}, error => { if (error) finish(unavailable('runtime')); });
  });
}

async function inspectLegacyText(data: Buffer, person: string, signal: AbortSignal, work: string) {
  if (signal.aborted) return unavailable('cancelled');
  if (process.platform !== 'darwin') return unavailable('legacy_format');
  // Some Macs have only TextEdit's system converter. Its text output carries no
  // reliable page, paragraph or image coordinates. Keep its evidence text-only.
  const sandbox = await legacyOfficeSandbox('/usr/bin/textutil', work);
  const output = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(sandbox.command, [...sandbox.prefix, '-convert', 'txt', '-format', 'doc',
      '-stdin', '-stdout', '-noload', '-nostore', '-encoding', 'UTF-8'], {
      timeout: 1400, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, signal, encoding: 'buffer',
      cwd: work, env: {PATH: '/usr/bin:/bin', TMPDIR: work},
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin?.on('error', () => {});
    child.stdin?.end(data);
  });
  return inspectModern(output, 'legacy_text', person, signal);
}

export async function inspectEmbeddedSignature({data, format, person, signal}: Input): Promise<EmbeddedSignatureResult> {
  if (signal.aborted) return unavailable('cancelled');
  if (data.length > embeddedSignatureByteLimit) return unavailable('size');
  if (!data.length || !person.trim() || person.length > 80 || /[\p{Cc}/\\]/u.test(person)) return unavailable('format');
  if (format === 'pdf' || format === 'docx') {
    const magic = format === 'pdf' ? '%PDF-' : 'PK\x03\x04';
    if (!data.subarray(0, magic.length).equals(Buffer.from(magic))) return unavailable('format');
    return inspectModern(data, format, person, signal);
  }
  if (format !== 'doc') return unavailable('format');
  try { inspectLegacyWord(data); } catch { return unavailable('format'); }
  // Reuse the repository's macro-disabled, sandboxed legacy converter. The original
  // file and its path never enter the converter, and its private copy has no lasting output.
  const work = await mkdtemp(join(tmpdir(), 'butler-doc-inspection-'));
  try {
    const input = join(work, 'source.doc');
    await writeFile(input, data, {mode: 0o600});
    const pdf = await convertOfficeToPdf(input, work, 'doc', {signal, timeoutMs: 3500});
    if ((await stat(pdf)).size > embeddedSignatureByteLimit) return unavailable('size');
    const result = await inspectModern(await readFile(pdf), 'pdf', person, signal);
    return {...result, limited: true, reason: result.reason ?? 'legacy_format'};
  } catch {
    try { return await inspectLegacyText(data, person, signal, work); }
    catch { return unavailable(signal.aborted ? 'cancelled' : 'legacy_format'); }
  } finally {
    await rm(work, {recursive: true, force: true});
  }
}
