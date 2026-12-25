import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { json, type RemoteHandler } from '../remote/types.js';
import { copilotAudioBody } from '../../shared/remote/core.js';
import { secureDirectory } from '../../shared/private-files.mjs';

const exec = promisify(execFile);
// The watch command runs TypeScript from src after the ordinary release build.
const helperPath = import.meta.url.endsWith('.ts')
  ? '../../../dist/server/server/copilot/copilot-transcribe'
  : './copilot-transcribe';
const binary = fileURLToPath(new URL(helperPath, import.meta.url));
const message = (error: string, status: number) => json({ error }, status);

export function decodeCopilotAudio(base64: string): Buffer | null {
  const wav = Buffer.from(base64, 'base64');
  if (
    wav.length <= 44 ||
    wav.length > 44 + 32000 * 10 ||
    wav.length % 2 ||
    wav.toString('base64') !== base64
  )
    return null;
  if (
    wav.toString('ascii', 0, 4) !== 'RIFF' ||
    wav.readUInt32LE(4) !== wav.length - 8 ||
    wav.toString('ascii', 8, 16) !== 'WAVEfmt '
  )
    return null;
  if (
    wav.readUInt32LE(16) !== 16 ||
    wav.readUInt16LE(20) !== 1 ||
    wav.readUInt16LE(22) !== 1 ||
    wav.readUInt32LE(24) !== 16000
  )
    return null;
  if (wav.readUInt32LE(28) !== 32000 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16)
    return null;
  if (wav.toString('ascii', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44) return null;
  return wav;
}

async function recognize(file: string, signal: AbortSignal) {
  const { stdout } = await exec(binary, [file], { timeout: 30000, maxBuffer: 32 * 1024, signal });
  return stdout.trim();
}

export function createTranscriptionHandler(transcribe = recognize): RemoteHandler {
  let active = 0;
  return async ({ body }, context) => {
    context.assertAuthorized();
    const wav = decodeCopilotAudio(copilotAudioBody.parse(body).audio);
    if (!wav) return message('语音格式不正确，请重新说一次。', 400);
    if (active >= 2) return message('主机正在识别其他语音，请稍后再试。', 429);
    active++;
    let directory: string | undefined;
    try {
      context.signal.throwIfAborted();
      directory = await mkdtemp(join(tmpdir(), 'cloustra-voice-'));
      secureDirectory(directory);
      const file = join(directory, 'input.wav');
      await writeFile(file, wav, { mode: 0o600, flag: 'wx', signal: context.signal });
      const text = await transcribe(file, context.signal);
      context.assertAuthorized();
      return json({ text });
    } catch (error) {
      if (context.signal.aborted) throw error;
      context.assertAuthorized();
      const code = (error as NodeJS.ErrnoException & { code?: number | string }).code;
      if (String(code) === '4')
        return message('主机缺少简体中文语音识别资源，请在主机安装后重试。', 503);
      if (code === 'ENOENT' || String(code) === '3')
        return json({code:'NO_HOST_SPEECH_ENGINE',error:'当前主机没有可用的中文语音识别引擎。'}, 503);
      return message('主机暂时无法识别这段语音，请再说一次。', 503);
    } finally {
      try {
        if (directory) await rm(directory, { recursive: true, force: true });
      } finally {
        active--;
      }
    }
  };
}
