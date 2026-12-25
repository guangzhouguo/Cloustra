import { expect, it } from 'vitest';
import { remoteContract } from '../src/shared/remote/registry';
import { isAllowedPublicRequest } from '../src/server/public-policy';

it('makes voice transcription an authenticated read with a bounded JSON body on all regular transports', () => {
  const contract = remoteContract('core.copilotTranscribe');
  expect(contract?.path).toBe('/api/copilot/transcribe');
  expect(contract?.mutation).toBe('read');
  expect(contract?.bodyLimit).toBeLessThanOrEqual(512 * 1024);
  expect(isAllowedPublicRequest('POST', '/api/copilot/transcribe')).toBe(true);
  expect(isAllowedPublicRequest('GET', '/api/copilot/transcribe')).toBe(false);
});

import { createTranscriptionHandler, decodeCopilotAudio } from '../src/server/copilot/transcription';
import { access, stat } from 'node:fs/promises';
import { privatePath } from '../src/shared/private-files.mjs';
import type { RemoteContext } from '../src/server/remote/types';

function sample(samples = 1600) {
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}
const context = (): RemoteContext => ({
  accessMode: 'local',
  signal: new AbortController().signal,
  csrfToken: '',
  assertAuthorized() {},
});
const request = () => ({
  operation: 'core.copilotTranscribe',
  body: { audio: sample().toString('base64') },
  query: {},
  params: {},
});
it('only accepts complete short mono PCM clips before launching a recognizer', () => {
  expect(decodeCopilotAudio(sample().toString('base64'))).toEqual(sample());
  const stereo = sample();
  stereo.writeUInt16LE(2, 22);
  for (const bytes of [stereo, sample(170000), sample().subarray(0, 101), sample(0)])
    expect(decodeCopilotAudio(bytes.toString('base64'))).toBeNull();
});
it('removes private scratch audio after success or failure', async () => {
  for (const fail of [true, false]) {
    let scratch = '';
    const run = createTranscriptionHandler(async (file) => {
      scratch = file;
      if (process.platform === 'win32') expect(privatePath(file)).toBe(true);
      else expect((await stat(file)).mode & 0o777).toBe(0o600);
      if (fail) throw Error('provider detail');
      return '你好';
    });
    const result = await run(request(), context());
    expect(result.status).toBe(fail ? 503 : 200);
    await expect(access(scratch)).rejects.toThrow();
    if (!fail) expect(result).toMatchObject({ body: { text: '你好' } });
  }
});
it('refuses revoked access even after speech has been recognized', async () => {
  let enabled = true;
  const run = createTranscriptionHandler(async () => {
    enabled = false;
    return '你好';
  });
  await expect(
    run(request(), {
      ...context(),
      assertAuthorized() {
        if (!enabled) throw Error('revoked');
      },
    }),
  ).rejects.toThrow('revoked');
});

it('enables the bundled Mandarin fallback only for a missing host speech engine',async()=>{
  for (const code of ['ENOENT','3','4','EACCES']) {
    const handler=createTranscriptionHandler(async()=>{throw Object.assign(Error('private diagnostics'),{code});});
    const result=await handler(request(),context());
    expect(result.status).toBe(503);
    if (code==='ENOENT'||code==='3') expect(result).toMatchObject({body:{code:'NO_HOST_SPEECH_ENGINE'}});
    else expect(result).not.toHaveProperty('body.code');
    expect(JSON.stringify(result)).not.toContain('private diagnostics');
  }
});
