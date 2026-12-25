import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createCopilotVoice, type VoiceState } from '../src/client/copilot/voice';
import { apiPost } from '../src/client/api';

vi.mock('../src/client/api', () => ({ apiPost: vi.fn() }));
const offline = vi.hoisted(() => ({transcribe: vi.fn(), close: vi.fn()}));
vi.mock('../src/client/copilot/local-speech', () => ({
  LocalSpeech: class { transcribe = offline.transcribe; close = offline.close; },
}));
const voices: Array<ReturnType<typeof createCopilotVoice>> = [];
class Recognition {
  static instances: Recognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onresult: ((event: any) => void) | null = null;
  constructor() {
    Recognition.instances.push(this);
  }
  start() {
    this.onstart?.();
  }
  abort() {
    this.onend?.();
  }
  result(text: string, isFinal = true, index = 0) {
    const results: any[] = [];
    results[index] = Object.assign([{ transcript: text }], { isFinal });
    this.onresult?.({ resultIndex: index, results });
  }
}
class Utterance {
  onstart: (() => void) | null = null;
  volume = 1;
  text: string;
  lang = '';
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}
let utterances: Utterance[],
  tracks: EventTarget[],
  contexts: Audio[],
  cancelled: number,
  stopped: number,
  closed: number,
  processor: {
    onaudioprocess: ((event: any) => void) | null;
    connect: () => void;
    disconnect: () => void;
  };
class Audio {
  sampleRate = 16000;
  state = 'running';
  destination = {};
  onstatechange: (() => void) | null = null;
  constructor() {
    contexts.push(this);
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createScriptProcessor() {
    processor = { onaudioprocess: null, connect() {}, disconnect() {} };
    return processor;
  }
  createGain() {
    return { gain: { value: 1 }, connect() {}, disconnect() {} };
  }
  async resume() {}
  async close() {
    closed++;
  }
}
function stream() {
  const track = Object.assign(new EventTarget(), {
    stop() {
      stopped++;
    },
  });
  tracks.push(track);
  return { getTracks: () => [track] };
}
function fixture() {
  const texts: string[] = [],
    states: Array<[VoiceState, string?]> = [];
  const voice = createCopilotVoice({
    onText: (text) => texts.push(text),
    onState: (state, detail) => states.push([state, detail]),
  });
  voices.push(voice);
  return { voice, texts, states };
}
function audio(value: number, blocks = 1) {
  for (let i = 0; i < blocks; i++)
    processor.onaudioprocess?.({
      inputBuffer: {
        getChannelData: () =>
          Float32Array.from({ length: 4096 }, (_, n) => {
            const t = n / (contexts.at(-1)?.sampleRate ?? 16000);
            return (
              value *
              (0.6 + 0.38 * Math.sin(2 * Math.PI * 12 * t)) *
              Math.sin(2 * Math.PI * 380 * t)
            );
          }),
      },
    });
}
async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
beforeEach(() => {
  Recognition.instances = [];
  utterances = [];
  tracks = [];
  contexts = [];
  cancelled = 0;
  stopped = 0;
  closed = 0;
  vi.stubGlobal('SpeechRecognition', Recognition);
  vi.stubGlobal('webkitSpeechRecognition', undefined);
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  vi.stubGlobal('speechSynthesis', {
    speak: (value: Utterance) => { utterances.push(value); value.onstart?.(); },
    cancel: () => cancelled++,
    pause: vi.fn(),
    resume: vi.fn(),
  });
  vi.stubGlobal('navigator', {
    language: 'zh-CN',
    userAgent: 'Fixture',
    mediaDevices: { getUserMedia: async () => stream() },
  });
  vi.stubGlobal('AudioContext', Audio);
  vi.mocked(apiPost).mockReset();
});
afterEach(() => {
  for (const voice of voices.splice(0)) voice.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('submits only completed speech once and keeps listening across recognition sessions', async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.voice.start();
  const first = Recognition.instances[0];
  expect(first.continuous).toBe(true);
  expect(first.interimResults).toBe(true);
  expect(first.lang).toBe('zh-CN');
  first.onresult?.({
    resultIndex: 0,
    results: [Object.assign([{ transcript: '不清楚的声音', confidence: 0.2 }], { isFinal: true })],
  });
  first.result('预览', false, 1);
  expect(f.texts).toEqual([]);
  first.result('  你好  ', true, 1);
  first.result('  你好  ', true, 1);
  expect(f.texts).toEqual(['你好']);
  expect(f.states.at(-1)?.[0]).toBe('thinking');
  first.onend?.();
  await vi.advanceTimersByTimeAsync(300);
  Recognition.instances.at(-1)!.result('下一句');
  expect(f.texts).toEqual(['你好', '下一句']);
});

it('suspends recognition during speech, resumes afterward, and ignores stale playback callbacks after interruption', async () => {
  const f = fixture();
  await f.voice.start();
  vi.useFakeTimers();
  const original = Recognition.instances[0],
    lateResult = original.onresult;
  f.voice.speak('我在这里。');
  expect(utterances.map((u) => u.text)).toEqual(['我在这里。']);
  expect(f.states.at(-1)?.[0]).toBe('speaking');
  lateResult?.({
    resultIndex: 0,
    results: [Object.assign([{ transcript: '我在这里。' }], { isFinal: true })],
  });
  expect(f.texts).toEqual([]);
  const oldEnd = utterances[0].onend;
  f.voice.interrupt();
  await vi.advanceTimersByTimeAsync(250);
  expect(f.states.at(-1)?.[0]).toBe('listening');
  expect(cancelled).toBeGreaterThan(0);
  f.voice.speak('新的回答');
  oldEnd?.();
  expect(f.states.at(-1)?.[0]).toBe('speaking');
  utterances[1].onend?.();
  await vi.advanceTimersByTimeAsync(250);
  Recognition.instances.at(-1)!.result('继续');
  expect(f.texts).toEqual(['继续']);
});

it('never restarts or publishes old recognition results after hangup', async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.voice.start();
  const r = Recognition.instances[0],
    end = r.onend,
    result = r.onresult;
  f.voice.stop();
  end?.();
  result?.({
    resultIndex: 0,
    results: [Object.assign([{ transcript: '迟到' }], { isFinal: true })],
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.texts).toEqual([]);
  expect(Recognition.instances).toHaveLength(1);
  expect(f.states.at(-1)?.[0]).toBe('idle');
});

it('automatically transcribes a microphone utterance as mono PCM16 WAVE after silence', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockResolvedValue({ text: '  主机识别结果  ' });
  const f = fixture();
  await f.voice.start();
  audio(0, 5);
  expect(apiPost).not.toHaveBeenCalled();
  audio(0.5, 3);
  audio(0, 4);
  await settle();
  expect(f.texts).toEqual(['主机识别结果']);
  const [path, body, , signal] = vi.mocked(apiPost).mock.calls[0];
  expect(path).toBe('/api/copilot/transcribe');
  expect(signal).toBeInstanceOf(AbortSignal);
  const bytes = Buffer.from((body as { audio: string }).audio, 'base64');
  expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
  expect(bytes.toString('ascii', 8, 12)).toBe('WAVE');
  expect(bytes.readUInt16LE(20)).toBe(1);
  expect(bytes.readUInt16LE(22)).toBe(1);
  expect(bytes.readUInt32LE(24)).toBe(16000);
  expect(bytes.readUInt16LE(34)).toBe(16);
  expect(bytes.readUInt32LE(40)).toBe(bytes.length - 44);
  expect(bytes.subarray(44).some((b) => b !== 0)).toBe(true);
  f.voice.stop();
  expect(stopped).toBe(1);
  expect(closed).toBe(1);
});

it('uses the local Mandarin model for the call when the host reports a missing engine', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockRejectedValue(Object.assign(Error('engine unavailable'), {code: 'NO_HOST_SPEECH_ENGINE'}));
  offline.transcribe.mockResolvedValue('本机语音');
  const f = fixture();
  await f.voice.start();
  for (let i = 1; i <= 2; i++) {
    audio(0.5, 3);
    audio(0, 4);
    await vi.waitFor(() => expect(f.texts).toHaveLength(i));
  }
  expect(f.texts).toEqual(['本机语音', '本机语音']);
  expect(apiPost).toHaveBeenCalledOnce();
  f.voice.stop();
  expect(offline.close).toHaveBeenCalledOnce();
});

it('falls back when the browser speech service is unavailable but does not bypass a microphone permission denial', async () => {
  const f = fixture();
  await f.voice.start();
  Recognition.instances[0].onerror?.({ error: 'network' });
  await settle();
  vi.mocked(apiPost).mockResolvedValue({ text: '回退' });
  audio(0.5, 3);
  audio(0, 4);
  await settle();
  expect(f.texts).toEqual(['回退']);
  const denied = fixture();
  await denied.voice.start();
  Recognition.instances.at(-1)!.onerror?.({ error: 'not-allowed' });
  expect(denied.states.at(-1)?.[0]).toBe('error');
  expect(denied.states.at(-1)?.[1]).toMatch(/麦克风|权限/);
});

it('releases a microphone whose permission resolves after hangup', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  let grant!: (value: any) => void;
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: () =>
        new Promise((resolve) => {
          grant = resolve;
        }),
    },
  });
  const f = fixture(),
    starting = f.voice.start();
  f.voice.stop();
  grant(stream());
  await starting;
  expect(stopped).toBe(1);
  expect(f.states.at(-1)?.[0]).toBe('idle');
  expect(apiPost).not.toHaveBeenCalled();
});

it('aborts a pending transcription and ignores its late text after hangup or interruption', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  let reply!: (value: any) => void;
  vi.mocked(apiPost).mockImplementation(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  const f = fixture();
  await f.voice.start();
  audio(0.5, 3);
  audio(0, 4);
  const signal = vi.mocked(apiPost).mock.calls[0][3]!;
  f.voice.interrupt();
  expect(signal.aborted).toBe(true);
  reply({ text: '已取消' });
  await settle();
  expect(f.texts).toEqual([]);
  expect(f.states.at(-1)?.[0]).toBe('listening');
  audio(0.5, 3);
  audio(0, 4);
  f.voice.stop();
  reply({ text: '已挂断' });
  await settle();
  expect(f.texts).toEqual([]);
  expect(f.states.at(-1)?.[0]).toBe('idle');
});

it('reports microphone and transcription errors and releases its capture resources', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async () => {
        throw new DOMException('denied', 'NotAllowedError');
      },
    },
  });
  const denied = fixture();
  await expect(denied.voice.start()).rejects.toThrow();
  expect(denied.states.at(-1)?.[0]).toBe('error');
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream() } });
  vi.mocked(apiPost).mockRejectedValue(Error('转写不可用'));
  const f = fixture();
  await f.voice.start();
  audio(0.5, 3);
  audio(0, 4);
  await settle();
  expect(f.states.at(-1)).toEqual(['error', '转写不可用']);
  expect(stopped).toBe(1);
  expect(closed).toBe(1);
});

it('splits a long utterance below the direct frame ceiling and publishes one combined text only after silence', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  let part = 0;
  vi.mocked(apiPost).mockImplementation(async () => ({ text: ++part === 1 ? '前半句' : '后半句' }));
  const f = fixture();
  await f.voice.start();
  audio(0.5, 36);
  await settle();
  expect(f.texts).toEqual([]);
  audio(0.5, 4);
  audio(0, 4);
  await settle();
  await settle();
  expect(f.texts).toEqual(['前半句 后半句']);
  expect(vi.mocked(apiPost).mock.calls).toHaveLength(2);
  for (const [, body] of vi.mocked(apiPost).mock.calls) {
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(512 * 1024);
    const bytes = Buffer.from((body as { audio: string }).audio, 'base64');
    expect(bytes.readUInt32LE(40)).toBeLessThanOrEqual(9 * 32000);
  }
});

it('resamples an Electron microphone to 16 kHz without attempting the unusable browser speech service', async () => {
  class HighRateAudio extends Audio {
    sampleRate = 48000;
  }
  vi.stubGlobal('AudioContext', HighRateAudio);
  vi.stubGlobal('navigator', {
    language: 'zh-CN',
    userAgent: 'Chrome Electron/40',
    mediaDevices: { getUserMedia: async () => stream() },
  });
  vi.mocked(apiPost).mockResolvedValue({ text: '桌面语音' });
  const f = fixture();
  await f.voice.start();
  audio(0.5, 6);
  audio(0, 10);
  await settle();
  expect(Recognition.instances).toHaveLength(0);
  expect(f.texts).toEqual(['桌面语音']);
  const bytes = Buffer.from(
    (vi.mocked(apiPost).mock.calls[0][1] as { audio: string }).audio,
    'base64',
  );
  expect(bytes.readUInt32LE(24)).toBe(16000);
  expect(bytes.readUInt32LE(40)).toBe(Math.floor((6 * 4096 + 48000 * 0.2) / 3) * 2);
});

it('stops with explicit feedback rather than dropping audio when transcription cannot keep up', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockImplementation(() => new Promise(() => {}));
  const f = fixture();
  await f.voice.start();
  audio(0.5, 145);
  expect(f.texts).toEqual([]);
  expect(f.states.at(-1)?.[0]).toBe('error');
  expect(f.states.at(-1)?.[1]).toMatch(/跟不上/);
  expect(stopped).toBe(1);
  expect(vi.mocked(apiPost).mock.calls[0][3]!.aborted).toBe(true);
});

it('can start a new microphone while an older stopped permission request is still pending', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  let grant!: (value: any) => void,
    calls = 0;
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: () =>
        ++calls === 1
          ? new Promise((resolve) => {
              grant = resolve;
            })
          : Promise.resolve(stream()),
    },
  });
  const f = fixture(),
    old = f.voice.start();
  f.voice.stop();
  await f.voice.start();
  grant(stream());
  await old;
  vi.mocked(apiPost).mockResolvedValue({ text: '新通话' });
  audio(0.5, 3);
  audio(0, 4);
  await settle();
  expect(f.texts).toEqual(['新通话']);
  expect(stopped).toBe(1);
});

it('bounds continuously unended speech and never sends partial tasks', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockResolvedValue({ text: '仍在说' });
  const f = fixture();
  await f.voice.start();
  for (let i = 0; i < 480; i++) {
    audio(0.5);
    await settle();
  }
  expect(f.texts).toEqual([]);
  expect(f.states.at(-1)?.[0]).toBe('error');
  expect(f.states.at(-1)?.[1]).toMatch(/两分钟/);
  expect(stopped).toBe(1);
});

it('uses microphone transcription when an advertised recognition constructor cannot initialize', async () => {
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      constructor() {
        throw Error('Speech service unsupported');
      }
    },
  );
  vi.mocked(apiPost).mockResolvedValue({ text: '实际可用回退' });
  const f = fixture();
  await f.voice.start();
  await settle();
  audio(0.5, 3);
  audio(0, 4);
  await settle();
  expect(f.texts).toEqual(['实际可用回退']);
});

it('can restart after the microphone ends while its audio context is still resuming', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  let resume!: (value?: unknown) => void,
    resumes = 0;
  class SlowAudio extends Audio {
    override async resume() {
      if (++resumes === 1)
        await new Promise((resolve) => {
          resume = resolve;
        });
    }
  }
  vi.stubGlobal('AudioContext', SlowAudio);
  const f = fixture(),
    old = f.voice.start();
  await settle();
  tracks[0].dispatchEvent(new Event('ended'));
  expect(f.states.at(-1)?.[0]).toBe('error');
  const retry = f.voice.start();
  await settle();
  resume();
  await Promise.all([old, retry]);
  vi.mocked(apiPost).mockResolvedValue({ text: '重新开始' });
  audio(0.5, 3);
  audio(0, 4);
  await settle();
  expect(f.texts).toEqual(['重新开始']);
});

it('listens during playback, pauses on speech and sends the interruption once, including its onset', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockResolvedValue({ text: '换个话题' });
  const f = fixture();
  await f.voice.start();
  f.voice.pauseInput();
  f.voice.speak('很长的一段回答');
  const oldEnd = utterances[0].onend,
    oldError = utterances[0].onerror;
  expect((tracks[0] as MediaStreamTrack).enabled).toBe(true);
  audio(0.35);
  expect(speechSynthesis.pause).toHaveBeenCalledTimes(1);
  audio(0.5, 2);
  expect(f.states.at(-1)?.[0]).toBe('listening');
  expect(apiPost).not.toHaveBeenCalled();
  oldEnd?.();
  oldError?.({ error: 'interrupted' });
  audio(0, 4);
  await settle();
  expect(f.texts).toEqual(['换个话题']);
  const bytes = Buffer.from(
    (vi.mocked(apiPost).mock.calls[0][1] as { audio: string }).audio,
    'base64',
  );
  expect(bytes.readUInt32LE(40)).toBe((3 * 4096 + 0.2 * 16000) * 2);
  expect(tracks).toHaveLength(1);
});

it('resumes a paused utterance if speaker leakage disappears and ignores its acoustic tail', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('SpeechRecognition', undefined);
  const f = fixture();
  await f.voice.start();
  f.voice.speak('助手播报');
  audio(0.5);
  audio(0, 4);
  expect(speechSynthesis.resume).toHaveBeenCalledTimes(1);
  expect(f.states.at(-1)?.[0]).toBe('speaking');
  utterances[0].onend?.();
  audio(0.4);
  audio(0, 4);
  await vi.advanceTimersByTimeAsync(250);
  expect(f.states.at(-1)?.[0]).toBe('listening');
  expect(apiPost).not.toHaveBeenCalled();
  expect(f.texts).toEqual([]);
});

it('interrupts on a new interim browser transcript while suppressing recognized playback and late synthesis events', async () => {
  const f = fixture();
  await f.voice.start();
  f.voice.pauseInput();
  f.voice.speak('我来解释这个问题。');
  const r = Recognition.instances.at(-1)!;
  const oldEnd = utterances[0].onend;
  r.result('我来解释', false);
  r.result('我来解释这个问题。', true);
  expect(f.texts).toEqual([]);
  expect(f.states.at(-1)?.[0]).toBe('speaking');
  r.result('等一下', false, 1);
  expect(f.states.at(-1)?.[0]).toBe('listening');
  oldEnd?.();
  r.result('等一下，我有个新问题', true, 1);
  r.result('等一下，我有个新问题', true, 1);
  expect(f.texts).toEqual(['等一下，我有个新问题']);
});

it('strips an observed playback prefix when native recognition joins both voices in one segment', async () => {
  const f = fixture();
  await f.voice.start();
  f.voice.speak('苹果和香蕉');
  const r = Recognition.instances.at(-1)!;
  r.result('苹果和香蕉', false);
  r.result('苹果和香蕉，等我一下', false);
  r.result('苹果和香蕉，等我一下。');
  expect(f.texts).toEqual(['等我一下。']);
});
it('reports a suspended microphone audio context instead of claiming to still be listening', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  const f = fixture();
  await f.voice.start();
  contexts[0].state = 'suspended';
  contexts[0].onstatechange?.();
  expect(f.states.at(-1)?.[0]).toBe('error');
  expect(stopped).toBe(1);
  expect(closed).toBe(1);
});

it.each([{ status: 503 }, { status: 429 }, { code: 'NETWORK' }, { code: 'TIMEOUT' }])(
  'keeps the call listening after a transient transcription failure %j without replaying the failed audio',
  async (cause) => {
    vi.stubGlobal('SpeechRecognition', undefined);
    vi.mocked(apiPost)
      .mockRejectedValueOnce(Object.assign(Error('temporary'), cause))
      .mockResolvedValue({ text: '下一句' });
    const f = fixture();
    await f.voice.start();
    audio(0.5, 3);
    audio(0, 4);
    await settle();
    expect(f.states.at(-1)?.[0]).toBe('listening');
    expect(f.states.at(-1)?.[1]).toMatch(/重新说/);
    expect(f.texts).toEqual([]);
    expect(apiPost).toHaveBeenCalledTimes(1);
    audio(0.5, 3);
    audio(0, 4);
    await settle();
    expect(f.texts).toEqual(['下一句']);
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(stopped).toBe(0);
  },
);

it('discards the rest of a failed long utterance until silence, then accepts a fresh utterance', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  let reject!: (error: unknown) => void;
  vi.mocked(apiPost)
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, no) => {
          reject = no;
        }),
    )
    .mockResolvedValue({ text: '完整新句' });
  const f = fixture();
  await f.voice.start();
  audio(0.5, 36);
  reject(Object.assign(Error('busy'), { status: 503 }));
  await settle();
  audio(0.5, 12);
  audio(0, 4);
  await settle();
  expect(apiPost).toHaveBeenCalledTimes(1);
  expect(f.texts).toEqual([]);
  audio(0.5, 3);
  audio(0, 4);
  await settle();
  expect(f.texts).toEqual(['完整新句']);
  expect(apiPost).toHaveBeenCalledTimes(2);
});

it.each([401, 403, 400, 413])(
  'ends the call on a permanent or authorization failure %i',
  async (status) => {
    vi.stubGlobal('SpeechRecognition', undefined);
    vi.mocked(apiPost).mockRejectedValue(Object.assign(Error('denied'), { status }));
    const f = fixture();
    await f.voice.start();
    audio(0.5, 3);
    audio(0, 4);
    await settle();
    expect(f.states.at(-1)?.[0]).toBe('error');
    expect(stopped).toBe(1);
  },
);

it('prioritizes an explicit authorization refusal over a generic network error code', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockRejectedValue(
    Object.assign(Error('denied'), { status: 403, code: 'NETWORK' }),
  );
  const f = fixture();
  await f.voice.start();
  audio(0.5, 3);
  audio(0, 4);
  await settle();
  expect(f.states.at(-1)?.[0]).toBe('error');
  expect(stopped).toBe(1);
});

it('rejects steady ventilation, a keyboard impact and faint background audio before any upload, yet accepts nearby speech over the same noise', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockResolvedValue({ text: '近处说话' });
  const f = fixture();
  await f.voice.start();
  let n = 0;
  const feed = (blocks: number, speech: number, click = false) => {
    for (let j = 0; j < blocks; j++) {
      const data = Float32Array.from({ length: 4096 }, (_, i) => {
        const t = n++ / 16000;
        return (
          0.08 * Math.sin(2 * Math.PI * 80 * t) +
          speech * (0.5 + 0.45 * Math.sin(2 * Math.PI * 11 * t)) * Math.sin(2 * Math.PI * 380 * t) +
          (click && j === 0 && i < 90 ? 0.8 * Math.sin(i) : 0)
        );
      });
      processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => data } });
    }
  };
  feed(44, 0.004, true);
  await settle();
  expect(apiPost).not.toHaveBeenCalled();
  feed(3, 0.25);
  feed(5, 0);
  await settle();
  expect(f.texts).toEqual(['近处说话']);
  expect(apiPost).toHaveBeenCalledTimes(1);
});

it('mutes an existing microphone while waiting for inference and reuses it after an error or reply', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  const f = fixture();
  await f.voice.start();
  f.voice.pauseInput();
  expect((tracks[0] as MediaStreamTrack).enabled).toBe(false);
  audio(0.5, 40);
  audio(0, 5);
  expect(apiPost).not.toHaveBeenCalled();
  f.voice.resumeInput();
  expect((tracks[0] as MediaStreamTrack).enabled).toBe(true);
  expect(tracks).toHaveLength(1);
  vi.mocked(apiPost).mockResolvedValue({ text: '我继续说' });
  audio(0.5, 3);
  audio(0, 4);
  await settle();
  expect(f.texts).toEqual(['我继续说']);
});

it('preserves the spoken intent when Chinese and token are mixed on either recognition path', async () => {
  const f = fixture();
  await f.voice.start();
  const native = Recognition.instances[0];
  const examples = [
    ['我说等会我说的是修耗 toker。', '我说等会我说的是消耗 token。'],
    ['这个模型消耗多少 toke？', '这个模型消耗多少 token？'],
    ['请修复 token。', '请修复 token。'],
    ['修好 token 以后再说。', '修好 token 以后再说。'],
    ['Toker 是名字，变量是 toker_id。', 'Toker 是名字，变量是 toker_id。'],
    ['消耗 toker_id，剩余 tokenize。', '消耗 toker_id，剩余 tokenize。'],
  ];
  examples.forEach(([input], index) => native.result(input, true, index));
  expect(f.texts).toEqual(examples.map(([, expected]) => expected));
  f.voice.stop();
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockResolvedValue({ text: examples[0][0] });
  const host = fixture();
  await host.voice.start();
  audio(0.5, 4);
  audio(0, 4);
  await settle();
  expect(host.texts).toEqual([examples[0][1]]);
});

it('picks the installed local Mandarin female voice for Chinese replies on an English desktop', async () => {
  vi.stubGlobal('navigator', { language: 'en-US', userAgent: 'Fixture' });
  const voices = [
    { name: 'Li-mu', lang: 'zh-TW', localService: true },
    { name: 'Tingting', lang: 'zh-CN', localService: false },
    { name: '婷婷（增强）', lang: 'zh-CN', localService: true },
  ];
  const getVoices = vi.fn().mockReturnValueOnce([]).mockReturnValue(voices);
  Object.assign(speechSynthesis, { getVoices });
  const f = fixture();
  await f.voice.start();
  f.voice.speak('你好，我是小舱。');
  expect(utterances[0]).toMatchObject({ voice: voices[2], lang: 'zh-CN', rate: 1.12 });
});

it.each(['en-US', 'zh-CN'])('hints the new name in %s and retries without hints if unsupported', async (language) => {
  vi.stubGlobal('navigator', { ...navigator, language });
  class WithPhrases extends Recognition { phrases: object[] = []; }
  vi.stubGlobal('SpeechRecognition', WithPhrases);
  vi.stubGlobal('SpeechRecognitionPhrase', class { constructor(readonly phrase: string) {} });
  const f = fixture();
  await f.voice.start();
  const first = Recognition.instances[0] as WithPhrases;
  expect(first.phrases).toContainEqual({ phrase: 'Clouie' });
  expect(first.lang).toBe(language);
  if (language === 'zh-CN') expect(first.phrases).toContainEqual({ phrase: '消耗 token' });
  first.onerror?.({ error: 'phrases-not-supported' });
  const second = Recognition.instances[1] as WithPhrases;
  expect(second.phrases).toEqual([]);
  second.result('请修复 token');
  expect(f.texts).toEqual(['请修复 token']);
});

it('chooses an installed enhanced Mandarin voice by URI, then Meijia over compact Tingting', async () => {
  vi.stubGlobal('navigator', { language: 'zh-CN', userAgent: 'Fixture' });
  const ting = { name: 'Tingting', lang: 'zh-CN', localService: true };
  const mei = { name: '美佳', lang: 'zh-TW', localService: true };
  const enhanced = { ...ting, voiceURI: 'com.apple.voice.enhanced.zh-CN.Tingting' };
  const getVoices = vi.fn().mockReturnValue([ting, mei, enhanced]);
  Object.assign(speechSynthesis, { getVoices });
  const f = fixture();
  await f.voice.start();
  f.voice.speak('你好。');
  expect(utterances[0]).toMatchObject({ voice: enhanced, rate: 1.12 });
  getVoices.mockReturnValue([ting, mei]);
  f.voice.speak('下次见。');
  expect(utterances[1]).toMatchObject({ voice: mei, lang: 'zh-TW', rate: 1.12 });
});

it('keeps a mid-sentence pause, then sends confirmed speech within one callback of 600 ms with a short quiet tail', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockResolvedValue({ text: '消耗 token' });
  const f = fixture();
  await f.voice.start();
  contexts[0].sampleRate = 48000;
  audio(0.35, 6);
  audio(0, 6); // A 512 ms pause before the English word.
  expect(apiPost).not.toHaveBeenCalled();
  audio(0.35, 4);
  audio(0, 7); // 597 ms
  expect(apiPost).not.toHaveBeenCalled();
  audio(0, 1); // First callback after the 600 ms endpoint.
  await settle();
  expect(f.texts).toEqual(['消耗 token']);
  expect(apiPost).toHaveBeenCalledTimes(1);
  const pcm = Buffer.from((vi.mocked(apiPost).mock.calls[0][1] as { audio: string }).audio, 'base64');
  const seconds = (pcm.length - 44) / 32000;
  expect(seconds).toBeCloseTo(16 * 4096 / 48000 + 0.2, 2);
});

it('includes quiet consonants preceding an interruption without retaining older speaker audio', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  vi.mocked(apiPost).mockResolvedValue({ text: '停一下' });
  const f = fixture();
  await f.voice.start();
  contexts[0].sampleRate = 48000;
  f.voice.speak('上一句回复');
  audio(0.004, 6);
  audio(0.008, 2); // Below the detection threshold, but audible in captured PCM.
  audio(0.35, 6);
  audio(0, 10);
  await settle();
  expect(f.texts).toEqual(['停一下']);
  const pcm = Buffer.from((vi.mocked(apiPost).mock.calls[0][1] as { audio: string }).audio, 'base64');
  const samples = Array.from({ length: 2560 }, (_, i) => Math.abs(pcm.readInt16LE(44 + i * 2)));
  expect(Math.max(...samples)).toBeGreaterThan(130);
  expect(Math.max(...samples)).toBeLessThan(270);
});

it.each([['short interjection', 2, 0], ['soft ending above the quiet floor', 6, 0.012]] as const)(
  'allows the longer pause for a %s and preserves an audible ending',
  async (_, voicedBlocks, tailLevel) => {
    vi.stubGlobal('SpeechRecognition', undefined);
    vi.mocked(apiPost).mockResolvedValue({ text: '在' });
    const f = fixture();
    await f.voice.start();
    contexts[0].sampleRate = 48000;
    audio(0.35, voicedBlocks);
    audio(tailLevel, 8);
    expect(apiPost).not.toHaveBeenCalled();
    audio(tailLevel, 2);
    await settle();
    expect(f.texts).toEqual(['在']);
    if (tailLevel) {
      const pcm = Buffer.from((vi.mocked(apiPost).mock.calls[0][1] as { audio: string }).audio, 'base64');
      expect(pcm.length - 44).toBe(2 * Math.floor((voicedBlocks + 10) * 4096 / 3));
    }
  },
);


it('activates iOS speech in the call button gesture before asynchronous answers arrive', async () => {
  vi.stubGlobal('navigator', { ...navigator, language: 'zh-CN', userAgent: 'iPhone AppleWebKit' });
  let gesture = true, unlocked = false;
  const audible: string[] = [];
  speechSynthesis.speak = ((u: Utterance) => {
    if (gesture) unlocked = true;
    if (!unlocked) return; // WebKit silently returns without firing an event.
    if (u.volume) audible.push(u.text);
    u.onstart?.();
  }) as typeof speechSynthesis.speak;
  const f = fixture();
  const started = f.voice.start();
  gesture = false;
  await started;
  f.voice.speak('你好，我在听。');
  expect(audible).toEqual(['你好，我在听。']);
  expect(f.states.at(-1)?.[0]).toBe('speaking');
});

it('reports actual playback start, recovers a silently dropped request and ignores its late events', async () => {
  vi.useFakeTimers();
  speechSynthesis.speak = ((u: Utterance) => { utterances.push(u); }) as typeof speechSynthesis.speak;
  const f = fixture();
  await f.voice.start();
  const ended = vi.fn();
  f.voice.speak('这条需要播放', ended);
  expect(f.states.at(-1)?.[0]).toBe('preparing');
  const stale = utterances[0];
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.states.at(-1)?.[0]).toBe('listening');
  expect(f.states.some(([, detail]) => detail?.includes('播放'))).toBe(true);
  f.voice.speak('这条需要播放', ended);
  stale.onstart?.(); stale.onend?.();
  expect(f.states.at(-1)?.[0]).toBe('preparing');
  utterances[1].onstart?.();
  await vi.advanceTimersByTimeAsync(6000);
  expect(f.states.at(-1)?.[0]).toBe('speaking');
  expect(ended).not.toHaveBeenCalled();
  utterances[1].onend?.();
  expect(ended).toHaveBeenCalledTimes(1);
});

it('keeps browser recognition muted across a spoken reply and rejects stale results', async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.voice.start();
  const first = Recognition.instances[0];
  const late = first.onresult;
  f.voice.setMuted(true);
  expect(first.onresult).toBeNull();
  f.voice.speak('我还在。');
  expect(utterances.at(-1)?.text).toBe('我还在。');
  utterances.at(-1)?.onend?.();
  await vi.advanceTimersByTimeAsync(300);
  expect(Recognition.instances).toHaveLength(1);
  f.voice.setMuted(false);
  late?.({ resultIndex: 0, results: [Object.assign([{ transcript: '过期的话' }], { isFinal: true })] });
  Recognition.instances.at(-1)!.result('新的问题');
  expect(f.texts).toEqual(['新的问题']);
});

it('keeps microphone tracks disabled through permission, resume and speech while muted', async () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  const f = fixture();
  const opening = f.voice.start();
  f.voice.setMuted(true);
  await opening;
  const track = tracks[0] as MediaStreamTrack;
  expect(track.enabled).toBe(false);
  f.voice.pauseInput();
  f.voice.resumeInput();
  f.voice.speak('测试');
  expect(track.enabled).toBe(false);
  audio(0.4, 4);
  audio(0, 5);
  await settle();
  expect(apiPost).not.toHaveBeenCalled();
  f.voice.setMuted(false);
  expect(track.enabled).toBe(true);
});
