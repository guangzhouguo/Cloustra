import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium } from 'playwright-core';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { decodeCopilotAudio } from '../src/server/copilot/transcription';

// Headless Chrome receives only this synthesized fixture via its fake device.
// No real microphone, user profile, model service or desktop session is used.
const run = promisify(execFile),
  token = 'voice-browser-fixture';
let server: ViteDevServer | undefined, directory: string, wavPath: string, origin: string;
let failFirst = false;
let requests: Array<{ hash: string; seconds: number; peak: number; status: number }> = [];
const html = `<!doctype html><button id="start">Start call</button><script type="module">
import {createCopilotVoice} from '/src/client/copilot/voice.ts';
import {setToken,setAccessMode} from '/src/client/api.ts';
setAccessMode('local');setToken('${token}');
const probe=window.voiceProbe={texts:[],states:[],spoken:[],playback:[],tracks:[]};
const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia=async(...args)=>{const stream=await get(...args);probe.tracks.push(...stream.getTracks());return stream;};
const synth=speechSynthesis,speak=synth.speak.bind(synth),cancel=synth.cancel.bind(synth);
synth.cancel=()=>{if(synth.speaking)probe.playback.push('cancel-active');cancel();};
synth.speak=u=>{u.volume=0;probe.spoken.push(u.text);u.addEventListener('start',()=>probe.playback.push('start'));u.addEventListener('end',()=>probe.playback.push('end'));u.addEventListener('error',e=>probe.playback.push(e.error));speak(u);};
const voice=createCopilotVoice({onText(text){probe.texts.push(text);voice.speak(window.overlapTest && probe.texts.length === 1 ? 'This is a long answer. '.repeat(20) : 'Okay.');},onState(state,detail){probe.states.push({state,detail});}});
probe.voice=voice;document.querySelector('#start').onclick=()=>voice.start().catch(e=>probe.error=e.message);
</script>`;

function samples(wav: Buffer): Buffer {
  let offset = 12,
    format: Buffer | undefined,
    data: Buffer | undefined;
  while (offset + 8 <= wav.length) {
    const size = wav.readUInt32LE(offset + 4),
      type = wav.toString('ascii', offset, offset + 4);
    if (type === 'fmt ') format = wav.subarray(offset + 8, offset + 8 + size);
    if (type === 'data') data = wav.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  if (
    !format ||
    !data ||
    format.readUInt16LE(0) !== 1 ||
    format.readUInt16LE(2) !== 1 ||
    format.readUInt32LE(4) !== 16000 ||
    format.readUInt16LE(14) !== 16
  )
    throw Error('Synthetic voice fixture must be mono 16 kHz PCM16');
  return data;
}
function wave(pcm: Buffer): Buffer {
  const bytes = Buffer.alloc(44 + pcm.length);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(pcm.length, 40);
  pcm.copy(bytes, 44);
  return bytes;
}
beforeAll(async () => {
  if (process.platform !== 'darwin') return;
  directory = await mkdtemp(join(tmpdir(), 'copilot-fake-mic-'));
  wavPath = join(directory, 'two-phrases.wav');
  const phrases = [];
  for (const [i, text] of ['Hello there.', 'Good morning.'].entries()) {
    const path = join(directory, 'phrase-' + i + '.wav');
    await run(
      '/usr/bin/say',
      [
        '-v',
        'Samantha',
        '-r',
        '220',
        '--file-format=WAVE',
        '--data-format=LEI16@16000',
        '-o',
        path,
        text,
      ],
      { timeout: 10000 },
    );
    phrases.push(samples(await readFile(path)));
  }
  // Audible fan + distant speech + a single tap before the two nearby phrases.
  const room = Buffer.alloc(2 * 32000);
  for (let offset = 0; offset < room.length; offset += 2) {
    const frame = offset / 2;
    const distant = offset < phrases[0].length ? phrases[0].readInt16LE(offset) * 0.02 : 0;
    const fan = 2600 * Math.sin((2 * Math.PI * 80 * frame) / 16000);
    const tap = frame >= 14000 && frame < 14064 ? 14000 * Math.sin(frame) : 0;
    room.writeInt16LE(Math.round(distant + fan + tap), offset);
  }
  await writeFile(
    wavPath,
    wave(
      Buffer.concat([
        room,
        Buffer.alloc(32000),
        phrases[0],
        Buffer.alloc(4 * 32000),
        phrases[1],
        Buffer.alloc(3 * 32000),
      ]),
    ),
  );
  server = await createServer({
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
    plugins: [
      {
        name: 'copilot-voice-boundaries',
        configureServer(vite) {
          vite.middlewares.use((req, res, next) => {
            if (req.url === '/copilot-voice-probe') {
              res.setHeader('Content-Type', 'text/html');
              res.end(html);
              return;
            }
            if (req.url !== '/api/copilot/transcribe') return next();
            void (async () => {
              if (req.method !== 'POST' || req.headers['x-butler-token'] !== token)
                throw Error('Expected authenticated POST');
              const parts: Buffer[] = [];
              for await (const part of req) parts.push(Buffer.from(part));
              const body = Buffer.concat(parts);
              if (body.length > 512 * 1024)
                throw Error('Voice frame exceeds direct transport limit');
              const bytes = decodeCopilotAudio(JSON.parse(body.toString()).audio);
              if (!bytes) throw Error('Invalid projected WAV');
              let peak = 0;
              for (let i = 44; i < bytes.length; i += 2)
                peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)));
              const status = failFirst && requests.length === 0 ? 503 : 200;
              requests.push({
                hash: createHash('sha256').update(bytes).digest('hex'),
                seconds: (bytes.length - 44) / 32000,
                peak,
                status,
              });
              res.statusCode = status;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify(
                  status === 503
                    ? { error: 'Transient fixture recognition failure' }
                    : { text: requests.length === 1 ? '第一句' : '第二句' },
                ),
              );
            })().catch((error) => {
              res.statusCode = 500;
              res.end(JSON.stringify({ error: error.message }));
            });
          });
        },
      },
    ],
  });
  await server.listen();
  origin = 'http://127.0.0.1:' + (server.httpServer!.address() as { port: number }).port;
}, 20000);
afterAll(async () => {
  await server?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function start(overlap = false) {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--use-file-for-fake-audio-capture=' + wavPath + '%noloop',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  try {
    const page = await browser.newPage({
      locale: 'en-US',
      userAgent: 'Cloustra-Voice-Test Electron/40.0.0',
    });
    if (overlap)
      await page.addInitScript(() => {
        (window as any).overlapTest = true;
      });
    await page.goto(origin + '/copilot-voice-probe');
    await page.waitForFunction(() => !!(window as any).voiceProbe);
    await page.getByRole('button', { name: 'Start call' }).click();
    return { browser, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
const test = it.skipIf(process.platform !== 'darwin');
test('runs two actual fake-device utterances through VAD, authenticated PCM POST and native speech completion without restarting the call', async () => {
  requests = [];
  failFirst = false;
  const { browser, page } = await start();
  try {
    await expect
      .poll(() => page.evaluate(() => (window as any).voiceProbe.texts), { timeout: 20000 })
      .toEqual(['第一句', '第二句']);
    await expect
      .poll(
        () =>
          page.evaluate(
            () => (window as any).voiceProbe.playback.filter((s: string) => s === 'end').length,
          ),
        { timeout: 8000 },
      )
      .toBe(2);
    await page.waitForFunction(
      () => (window as any).voiceProbe.states.at(-1)?.state === 'listening',
    );
    const result = await page.evaluate(() => {
      const p = (window as any).voiceProbe;
      return {
        states: p.states,
        spoken: p.spoken,
        playback: p.playback,
        tracks: p.tracks.map((t: MediaStreamTrack) => t.readyState),
      };
    });
    expect(result.states.at(-1).state).toBe('listening');
    expect(result.states.some((s: any) => s.state === 'error')).toBe(false);
    expect(result.spoken).toEqual(['Okay.', 'Okay.']);
    expect(result.playback).toEqual(['start', 'end', 'start', 'end']);
    expect(result.tracks).toEqual(['live']);
    expect(requests).toHaveLength(2);
    expect(new Set(requests.map((r) => r.hash)).size).toBe(2);
    expect(requests.every((r) => r.seconds > 0.3 && r.seconds <= 9 && r.peak > 1000)).toBe(true);
    await page.evaluate(() => (window as any).voiceProbe.voice.stop());
    expect(
      await page.evaluate(() =>
        (window as any).voiceProbe.tracks.every((t: MediaStreamTrack) => t.readyState === 'ended'),
      ),
    ).toBe(true);
  } finally {
    await browser.close();
  }
}, 35000);

test('continues the same fake microphone call after one failed STT response, without replaying its audio or submitting a partial task', async () => {
  requests = [];
  failFirst = true;
  const { browser, page } = await start();
  try {
    await expect
      .poll(() => page.evaluate(() => (window as any).voiceProbe.texts), { timeout: 20000 })
      .toEqual(['第二句']);
    await expect
      .poll(() => page.evaluate(() => (window as any).voiceProbe.playback), { timeout: 8000 })
      .toEqual(['start', 'end']);
    await page.waitForFunction(
      () => (window as any).voiceProbe.states.at(-1)?.state === 'listening',
    );
    const result = await page.evaluate(() => {
      const p = (window as any).voiceProbe;
      return { states: p.states, spoken: p.spoken, tracks: p.tracks.length };
    });
    expect(
      result.states.some((s: any) => s.state === 'listening' && s.detail?.includes('重新说')),
    ).toBe(true);
    expect(result.states.some((s: any) => s.state === 'error')).toBe(false);
    expect(result.states.at(-1).state).toBe('listening');
    expect(result.tracks).toBe(1);
    expect(result.spoken).toEqual(['Okay.']);
    expect(requests.map((r) => r.status)).toEqual([503, 200]);
    expect(new Set(requests.map((r) => r.hash)).size).toBe(2);
    await page.evaluate(() => (window as any).voiceProbe.voice.stop());
  } finally {
    await browser.close();
  }
}, 35000);

test('interrupts an active native utterance from the second microphone phrase without a click or reopening the stream', async () => {
  requests = [];
  failFirst = false;
  const { browser, page } = await start(true);
  try {
    await page.waitForFunction(() => (window as any).voiceProbe.texts.length === 2, undefined, {
      timeout: 20000,
    });
    const p = await page.evaluate(() => {
      const v = (window as any).voiceProbe;
      return { texts: v.texts, events: v.playback, tracks: v.tracks.length };
    });
    expect(p.events[0]).toBe('start');
    expect(p.events).toContain('cancel-active');
    expect(p.texts).toEqual(['第一句', '第二句']);
    expect(p.tracks).toBe(1);
    expect(requests).toHaveLength(2);
  } finally {
    await browser.close();
  }
}, 35000);

// This acoustic regression uses the host's installed Chinese speech and English
// dictation assets. It never records a microphone or requests a model download.
it.runIf(process.platform === 'darwin' && process.env.CLOUSTRA_TEST_LOCAL_SPEECH === '1')(
  'recovers an English word from its audio in a Mandarin sentence while preserving the verb and a genuine English alternative',
  async () => {
    const binary = join(directory, 'transcribe');
    await run('/usr/bin/swiftc', ['-parse-as-library', '-O', 'src/server/copilot/transcribe.swift', '-o', binary]);
    async function spoken(voice: string, text: string) {
      const file = join(directory, 'fixture.wav');
      await run('/usr/bin/say', ['-v', voice, '-r', '185', '--file-format=WAVE', '--data-format=LEI16@16000', '-o', file, text]);
      const pcm = samples(await readFile(file));
      let start = 0, end = pcm.length;
      while (start < end && Math.abs(pcm.readInt16LE(start)) <= 50) start += 2;
      while (end > start && Math.abs(pcm.readInt16LE(end - 2)) <= 50) end -= 2;
      return pcm.subarray(Math.max(0, start - 480), end + 480);
    }
    const english = await spoken('Samantha', 'token');
    const repair = await spoken('Tingting', '请修复');
    const examples = [
      [await spoken('Tingting', '我说等会，我说的是消耗'), english, /消耗\s*token/i],
      [repair, english, /修复\s*token/i],
      [repair, await spoken('Samantha', 'Taken'), /修复\s*taken/i],
    ] as const;
    const file = join(directory, 'mixed.wav');
    for (const [mandarin, term, expected] of examples) {
      await writeFile(file, wave(Buffer.concat([Buffer.alloc(6400), mandarin, Buffer.alloc(1280), term, Buffer.alloc(6000)])));
      const { stdout } = await run(binary, [file], { timeout: 20000 });
      expect(stdout).toMatch(expected);
    }
  },
  60000,
);
