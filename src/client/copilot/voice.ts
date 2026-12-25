import { apiPost } from '../api';

export type VoiceState = 'idle' | 'listening' | 'thinking' | 'preparing' | 'speaking' | 'error';
interface RecognitionResult {
  isFinal: boolean;
  [index: number]: { transcript: string; confidence?: number };
}
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  phrases?: object[];
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult:
    | ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void;
  abort(): void;
}
type RecognitionConstructor = new () => Recognition;
type SpeechGlobal = typeof globalThis & {
  SpeechRecognition?: RecognitionConstructor;
  SpeechRecognitionPhrase?: new (phrase: string, boost: number) => object;
  webkitSpeechRecognition?: RecognitionConstructor;
  webkitAudioContext?: typeof AudioContext;
};
const SEGMENT_SECONDS = 9,
  MAX_UTTERANCE_SECONDS = 120;
function transientRecognitionFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { status?: number; code?: string };
  if (value.status !== undefined) return [408, 429, 500, 502, 503, 504].includes(value.status);
  return ['NETWORK', 'RESPONSE', 'TIMEOUT'].includes(value.code ?? '');
}

/** Encode only bounded voice segments. The 16 kHz mono PCM payload stays below
 * the direct connection's 512 KiB frame limit even after base64 + JSON. */
function wave(chunks: Float32Array[], frames: number, sampleRate: number): string {
  const input = new Float32Array(frames);
  let offset = 0;
  for (const chunk of chunks) {
    const count = Math.min(chunk.length, frames - offset);
    if (!count) break;
    input.set(chunk.subarray(0, count), offset);
    offset += count;
  }
  const count = Math.floor((frames * 16000) / sampleRate),
    bytes = new Uint8Array(44 + count * 2),
    view = new DataView(bytes.buffer);
  const label = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i);
  };
  label(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  label(8, 'WAVE');
  label(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, count * 2, true);
  const ratio = sampleRate / 16000;
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * ratio),
      end = Math.min(frames, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sample = 0;
    for (let j = start; j < end; j++) sample += input[j];
    sample = Math.max(-1, Math.min(1, sample / (end - start)));
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

// Inspect 10 ms windows in the existing microphone callback. A single loud
// impact, steady fan tone or distant low-level sound should not open a turn.
function microphoneSpeech(input: Float32Array, rate: number, floor: number) {
  const size = Math.round(rate / 100);
  let sum = 0,
    peak = 0,
    low = Infinity,
    above = 0,
    crossings = 0,
    windows = 0;
  for (let start = 0; start + size <= input.length; start += size) {
    let energy = 0,
      signChanges = 0;
    for (let i = start; i < start + size; i++) {
      energy += input[i] * input[i];
      if (i && input[i] < 0 !== input[i - 1] < 0) signChanges++;
    }
    const rms = Math.sqrt(energy / size);
    sum += rms;
    peak = Math.max(peak, rms);
    low = Math.min(low, rms);
    crossings += signChanges;
    if (signChanges >= 3 && rms >= Math.max(0.013, floor * 1.8)) above++;
    windows++;
  }
  const level = sum / Math.max(1, windows);
  const frequency = (crossings * rate) / (2 * Math.max(1, windows * size));
  const voiced =
    above >= 3 &&
    frequency > 85 &&
    frequency < 4500 &&
    peak > Math.max(0.02, floor * 2.6) &&
    peak - low > peak * 0.23;
  return { level, voiced, quiet: peak < 0.007 };
}

// A recognizer can hear the system speaker, including a fragment of the reply.
const spokenWords = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{Z}\s]/gu, '');

// These spellings recur in mixed Mandarin/English dictation. Only resolve them
// next to a usage expression. Preserve identifiers, names and genuine repair verbs.
function normalizeDictation(text: string) {
  return text.trim().replace(
    /(修耗|消耗|剩余)(了?(?:多少|几个|一些|的)?)\s*toke[nr]?(?!\w|[./-]\w)/giu,
    (_match, verb: string, quantity: string) =>
      (verb === '修耗' ? '消耗' : verb) + quantity + ' token',
  );
}

function setReplyVoice(
  utterance: SpeechSynthesisUtterance,
  locale: string,
  voices: SpeechSynthesisVoice[],
) {
  const chinese =
    /\p{Script=Han}/u.test(utterance.text) &&
    !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(utterance.text);
  utterance.lang = chinese && !/^(zh|yue|ja|ko)(-|$)/i.test(locale) ? 'zh-CN' : locale;
  utterance.rate = 1.12;
  if (!/^(zh|cmn|yue)(-|$)/i.test(utterance.lang)) return;
  const cantonese = /^(yue|zh-(?:Hant-)?(?:HK|MO))/i;
  const taiwanese = /^(?:zh|cmn)-(?:Hant|TW)/i;
  const wantsCantonese = cantonese.test(utterance.lang);
  const wantsTaiwanese = taiwanese.test(utterance.lang);
  let bestScore = -1;
  for (const voice of voices) {
    const lang = voice.lang.replace(/_/g, '-');
    if (
      !voice.localService ||
      !/^(zh|cmn|yue)(-|$)/i.test(lang) ||
      cantonese.test(lang) !== wantsCantonese
    )
      continue;
    const label = voice.name + ' ' + (voice.voiceURI ?? '');
    if (
      !/ting[- ]?ting|婷婷|晓晓|曉曉|xiaoxiao|xiaoyi|晓伊|huihui|慧慧|mei[- ]?jia|美[佳嘉]|曉臻|hsiaochen|sin[- ]?ji|善[怡兒]|siri[._ -]female/i.test(
        label,
      )
    )
      continue;
    const quality = /premium|优质|優質/i.test(label)
      ? 3
      : /enhanced|增强|增強|neural|natural|siri[._ -]female/i.test(label)
        ? 2
        : 0;
    // On standard Apple installs Meijia is an alternative to the compact Tingting voice.
    const meijia = /mei[- ]?jia|美[佳嘉]/i.test(label);
    const score =
      quality * 10 +
      (wantsTaiwanese && taiwanese.test(lang) ? 5 : 0) +
      (meijia ? 2 : 0) +
      (voice.default ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      utterance.voice = voice;
      utterance.lang = voice.lang;
    }
  }
}

export function createCopilotVoice(options: {
  onText: (text: string) => void;
  onState: (state: VoiceState, detail?: string) => void;
  onPlaybackBlocked?: () => void;
}) {
  const browser = globalThis as SpeechGlobal;
  let localSpeech: import('./local-speech').LocalSpeech | undefined;
  let active = false,
    generation = 0,
    speaking = false,
    speechGeneration = 0;
  let playbackText = '',
    overlapText = '';
  let playbackStartTimer: ReturnType<typeof setTimeout> | undefined;
  let echoTail: ReturnType<typeof setTimeout> | undefined;
  let probe:
    | { blocks: Array<{ samples: Float32Array; voiced: boolean }>; elapsed: number; voiced: number }
    | undefined;
  let probeCooldown = 0;
  let browserHints = true;
  let held = false,
    muted = false,
    noiseFloor = 0.005;
  let starting: Promise<void> | null = null,
    restart: ReturnType<typeof setTimeout> | undefined;
  let recognition: Recognition | null = null,
    recognitionType: RecognitionConstructor | undefined;
  let audio: {
    stream: MediaStream;
    context: AudioContext;
    source?: MediaStreamAudioSourceNode;
    processor?: ScriptProcessorNode;
    mute?: GainNode;
    ended: () => void;
  } | null = null;
  let captureStarting: Promise<void> | null = null;
  let chunks: Float32Array[] = [],
    frames = 0,
    totalFrames = 0,
    voicedFrames = 0,
    silentFrames = 0,
    quietFrames = 0,
    preRollFrames = 0;
  let preRoll: Float32Array[] = [];
  let utterance = false,
    awaitingFinal = false,
    discarding = false,
    discardSilence = 0,
    transcripts: string[] = [];
  let queue: Array<{ audio: string | null; final: boolean }> = [];
  let transcription: { controller: AbortController } | null = null;
  const state = (value: VoiceState, detail?: string) => options.onState(value, detail);
  const current = (run: number) => active && run === generation;
  const clearRestart = () => {
    if (restart !== undefined) clearTimeout(restart);
    restart = undefined;
  };
  function detachRecognition() {
    clearRestart();
    const value = recognition;
    recognition = null;
    if (value) {
      value.onstart = value.onend = value.onspeechstart = value.onresult = value.onerror = null;
      try {
        value.abort();
      } catch {}
    }
  }
  function resetCapture() {
    chunks = [];
    frames = totalFrames = voicedFrames = silentFrames = discardSilence = 0;
    quietFrames = preRollFrames = 0;
    preRoll = [];
    utterance = awaitingFinal = discarding = false;
    transcripts = [];
    overlapText = '';
    queue = [];
  }
  function cancelTranscription() {
    const value = transcription;
    transcription = null;
    value?.controller.abort();
    resetCapture();
  }
  function releaseAudio() {
    const value = audio;
    audio = null;
    if (!value) return;
    value.context.onstatechange = null;
    if (value.processor) value.processor.onaudioprocess = null;
    for (const node of [value.source, value.processor, value.mute])
      try {
        node?.disconnect();
      } catch {}
    for (const track of value.stream.getTracks()) {
      track.removeEventListener('ended', value.ended);
      track.stop();
    }
    void value.context.close().catch(() => {});
  }
  function enableMic(enabled: boolean) {
    for (const track of audio?.stream.getTracks() ?? []) track.enabled = enabled && !muted;
  }
  function resumeAfterSpeech(run: number) {
    if (echoTail !== undefined) clearTimeout(echoTail);
    echoTail = setTimeout(() => {
      echoTail = undefined;
      if (!current(run) || held) return;
      speaking = false;
      // Preserve a candidate that started just as synthesis ended.
      if (probe) return;
      playbackText = '';
      listen(run);
    }, 240);
  }
  function silence() {
    speechGeneration++;
    clearTimeout(playbackStartTimer);
    playbackStartTimer = undefined;
    speaking = false;
    playbackText = '';
    probe = undefined;
    probeCooldown = 0;
    clearTimeout(echoTail);
    echoTail = undefined;
    const synth = browser.speechSynthesis;
    synth?.cancel();
    if (synth?.paused) synth.resume();
  }
  function cleanup() {
    detachRecognition();
    cancelTranscription();
    releaseAudio();
    localSpeech?.close();
    localSpeech = undefined;
    silence();
  }
  function fail(error: unknown) {
    active = false;
    generation++;
    starting = null;
    captureStarting = null;
    cleanup();
    const name = error instanceof Error ? error.name : '';
    state(
      'error',
      name === 'NotAllowedError' || name === 'SecurityError'
        ? '无法使用麦克风，请在当前设备允许麦克风权限。'
        : error instanceof Error
          ? error.message
          : '语音连接不可用，请重新开始。',
    );
  }
  function emit(text: string) {
    const value = normalizeDictation(text);
    if (value) {
      state('thinking');
      options.onText(value);
    } else state('listening');
  }
  async function drain(run: number) {
    if (transcription || !current(run)) return;
    const job = queue.shift();
    if (!job) return;
    const request = { controller: new AbortController() };
    transcription = request;
    try {
      if (job.audio) {
        const signal = request.controller.signal;
        let result: {text: string};
        if (localSpeech) {
          result = {text: await localSpeech.transcribe(job.audio, signal)};
        } else {
          try {
            result = await apiPost<{text: string}>('/api/copilot/transcribe', {audio: job.audio}, 45000, signal);
          } catch (error) {
            if ((error as {code?: string})?.code !== 'NO_HOST_SPEECH_ENGINE') throw error;
            const {LocalSpeech} = await import('./local-speech');
            signal.throwIfAborted();
            localSpeech = new LocalSpeech();
            result = {text: await localSpeech.transcribe(job.audio, signal)};
          }
        }
        if (!current(run) || transcription !== request) return;
        if (typeof result?.text !== 'string') throw Error('语音转写返回无效，请重新开始。');
        if (result.text.trim()) transcripts.push(result.text.trim());
      }
      if (!current(run) || transcription !== request) return;
      if (job.final) {
        const text = transcripts.join(' ');
        const echo = overlapText && overlapText.includes(spokenWords(text));

        resetCapture();
        emit(echo ? '' : text);
      }
    } catch (error) {
      if (current(run) && transcription === request && !request.controller.signal.aborted) {
        if (transientRecognitionFailure(error)) {
          // The failed sentence has no reliable transcription. Discard all its
          // pieces, including any remaining speech before the next real pause;
          // continue with fresh microphone input, never replay old audio or tasks.
          const waitForPause = utterance && !awaitingFinal;
          transcription = null;
          request.controller.abort();
          resetCapture();
          discarding = waitForPause;
          state('listening', '本句转写暂时失败，请重新说；通话仍在收听。');
        } else fail(error);
      }
    } finally {
      if (transcription === request) {
        transcription = null;
        if (current(run)) void drain(run);
      }
    }
  }
  function segment(run: number, sampleRate: number, final: boolean) {
    if (queue.length >= 2) {
      fail(Error('语音转写跟不上当前发言，通话已暂停，请稍后重新开始。'));
      return;
    }
    // End-of-turn confirmation needs more quiet than the recognizer does.
    // Keep soft consonants and internal pauses; trim only the near-silent tail.
    const trim = final ? Math.max(0, quietFrames - Math.round(sampleRate * 0.2)) : 0;
    const sendFrames = Math.max(0, frames - trim);
    queue.push({ audio: sendFrames ? wave(chunks, sendFrames, sampleRate) : null, final });
    chunks = [];
    frames = 0;
    if (final) {
      awaitingFinal = true;
      state('thinking');
    }
    void drain(run);
  }
  function rememberOnset(input: Float32Array, sampleRate: number) {
    const limit = Math.round(sampleRate * 0.18);
    const block = input.slice(-limit);
    preRoll.push(block);
    preRollFrames += block.length;
    while (preRollFrames - preRoll[0].length >= limit) {
      preRollFrames -= preRoll.shift()!.length;
    }
    const excess = preRollFrames - limit;
    if (excess > 0) {
      preRoll[0] = preRoll[0].subarray(excess);
      preRollFrames = limit;
    }
  }
  function capture(input: Float32Array, sampleRate: number, run: number) {
    if (!current(run) || held || muted || awaitingFinal) return;
    const { level, voiced, quiet } = microphoneSpeech(input, sampleRate, noiseFloor);
    if (!voiced && !utterance) {
      const weight = 1 - Math.exp(-input.length / (sampleRate * 0.65));
      noiseFloor += weight * (Math.min(level, 0.08) - noiseFloor);
    }
    if (probe || speaking) {
      if (!probe) {
        probeCooldown = Math.max(0, probeCooldown - input.length);
        if (probeCooldown) return;
        if (!voiced) {
          rememberOnset(input, sampleRate);
          return;
        }
        probe = { blocks: [{ samples: input.slice(), voiced }], elapsed: 0, voiced: 0 };
        // Duck immediately. Echo dies away when playback is paused; a nearby
        // speaker keeps talking. Retain the first syllable for transcription.
        if (echoTail === undefined) browser.speechSynthesis.pause();
        return;
      }
      probe.blocks.push({ samples: input.slice(), voiced });
      const before = probe.elapsed;
      probe.elapsed += input.length;
      const tail = sampleRate * 0.1;
      if (voiced) probe.voiced += Math.max(0, probe.elapsed - Math.max(before, tail));
      if (probe.voiced >= sampleRate * 0.055) {
        const onset = probe.blocks;
        overlapText = playbackText;
        silence();
        for (const block of onset) record(block.samples, sampleRate, run, block.voiced);
      } else if (probe.elapsed >= sampleRate * 0.32) {
        probe = undefined;
        preRoll = [];
        preRollFrames = 0;
        probeCooldown = sampleRate * 0.45;
        if (speaking && echoTail === undefined) browser.speechSynthesis.resume();
        else if (!speaking) state('listening');
      }
      return;
    }
    record(input, sampleRate, run, voiced, quiet);
  }
  function record(
    input: Float32Array,
    sampleRate: number,
    run: number,
    voiced: boolean,
    quiet = false,
  ) {
    if (discarding) {
      discardSilence = voiced ? 0 : discardSilence + input.length;
      if (discardSilence >= sampleRate * 0.8) resetCapture();
      return;
    }
    if (!utterance) {
      if (!voiced) {
        rememberOnset(input, sampleRate);
        return;
      }
      utterance = true;
      state('listening');
      chunks.push(...preRoll);
      frames += preRollFrames;
      preRoll = [];
      preRollFrames = 0;
    }
    quietFrames = quiet ? quietFrames + input.length : 0;
    totalFrames += input.length;
    if (voiced) {
      voicedFrames += input.length;
      silentFrames = 0;
    } else silentFrames += input.length;
    if (totalFrames > sampleRate * MAX_UTTERANCE_SECONDS) {
      fail(Error('连续发言超过两分钟，请停顿后重新开始通话。'));
      return;
    }
    let offset = 0;
    while (offset < input.length && current(run)) {
      const count = Math.min(
        input.length - offset,
        Math.max(0, Math.floor(sampleRate * SEGMENT_SECONDS) - frames),
      );
      if (count) {
        chunks.push(input.slice(offset, offset + count));
        frames += count;
        offset += count;
      }
      if (frames >= sampleRate * SEGMENT_SECONDS) segment(run, sampleRate, false);
    }
    // A sustained voice followed by real quiet can complete sooner. Keep the
    // longer pause for short interjections or when background sound continues.
    const endDelay =
      voicedFrames >= sampleRate * 0.32 && quietFrames >= sampleRate * 0.6 ? 0.6 : 0.8;
    if (silentFrames >= sampleRate * endDelay) {
      if (voicedFrames >= sampleRate * 0.12) segment(run, sampleRate, true);
      else resetCapture();
    }
  }
  function startCapture(run: number): Promise<void> {
    if (captureStarting) return captureStarting;
    const work = (async () => {
      const media = browser.navigator?.mediaDevices,
        Context = browser.AudioContext ?? browser.webkitAudioContext;
      if (!media?.getUserMedia || !Context)
        throw Error('此设备无法采集麦克风，请使用支持录音的安全连接。');
      const supported = media.getSupportedConstraints?.() as
        | (MediaTrackSupportedConstraints & { voiceIsolation?: boolean })
        | undefined;
      const stream = await media.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
          ...(supported?.voiceIsolation ? { voiceIsolation: true } : {}),
        },
        video: false,
      });
      if (!current(run)) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      let context: AudioContext;
      try {
        context = new Context();
      } catch (error) {
        stream.getTracks().forEach((track) => track.stop());
        throw error;
      }
      const ended = () => {
        if (current(run)) fail(Error('麦克风连接已中断，请重新开始通话。'));
      };
      audio = { stream, context, ended };
      enableMic(!held);
      const resources = audio;
      for (const track of stream.getTracks()) track.addEventListener('ended', ended);
      await context.resume();
      if (!current(run) || audio !== resources) return;
      const source = context.createMediaStreamSource(stream),
        processor = context.createScriptProcessor(4096, 1, 1),
        mute = context.createGain();
      Object.assign(resources, { source, processor, mute });
      mute.gain.value = 0;
      context.onstatechange = () => {
        if (current(run) && audio === resources && context.state !== 'running')
          fail(Error('麦克风音频已暂停，请回到通话界面重新开始。'));
      };
      processor.onaudioprocess = (event) =>
        capture(event.inputBuffer.getChannelData(0), context.sampleRate, run);
      source.connect(processor);
      processor.connect(mute);
      mute.connect(context.destination);
      state(held ? 'thinking' : captureState());
    })().finally(() => {
      if (captureStarting === work) captureStarting = null;
    });
    captureStarting = work;
    return work;
  }
  function captureState(): VoiceState {
    if (!speaking) return 'listening';
    return playbackStartTimer === undefined ? 'speaking' : 'preparing';
  }
  function listen(run: number) {
    if (!current(run) || held) return;
    if (muted || audio) {
      state(captureState());
      return;
    }
    if (!recognitionType) {
      void startCapture(run).catch((error) => {
        if (current(run)) fail(error);
      });
      return;
    }
    detachRecognition();
    let value: Recognition;
    try {
      value = new recognitionType();
    } catch {
      recognitionType = undefined;
      void startCapture(run).catch((error) => {
        if (current(run)) fail(error);
      });
      return;
    }
    const seen = new Set<number>();
    const heardEcho = new Map<number, string>();
    recognition = value;
    const valid = () => current(run) && recognition === value && !held && !muted;
    value.continuous = true;
    value.interimResults = true;
    value.lang = browser.navigator?.language || 'zh-CN';
    if (
      browserHints && /^(zh|en)/i.test(value.lang) &&
      browser.SpeechRecognitionPhrase && 'phrases' in value
    ) {
      try {
        const Phrase = browser.SpeechRecognitionPhrase;
        const vocabulary = ['Clouie', 'Cloustra', 'Codex', 'DeepSeek', 'token'];
        if (/^zh/i.test(value.lang)) vocabulary.push('云舱', '小舱', '消耗 token', '修复 token');
        value.phrases = vocabulary.map((term) => new Phrase(term, 3));
      } catch {
        browserHints = false;
      }
    }
    value.onstart = () => {
      if (valid() && !speaking) state('listening');
    };
    value.onspeechstart = () => {
      if (valid() && !speaking) state('listening');
    };
    value.onresult = (event) => {
      if (!valid()) return;
      const completed: string[] = [];
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result || seen.has(i)) continue;
        if (result.isFinal) seen.add(i);
        const alternative = result[0];
        if (!alternative || (alternative.confidence && alternative.confidence < 0.55)) continue;
        let text = alternative.transcript.trim();
        const words = spokenWords(text);
        if (!words) continue;
        if (speaking) {
          if (playbackText.includes(words)) {
            if (!result.isFinal) heardEcho.set(i, text.replace(/[\p{P}\s]+$/u, ''));
            continue;
          }
          // Interim recognition is enough to stop the voice. Keep this same
          // recognizer alive so the final result includes the entire sentence.
          silence();
          state('listening');
        }
        if (result.isFinal) {
          const prefix = heardEcho.get(i);
          if (prefix && spokenWords(prefix).length >= 3 && text.startsWith(prefix))
            text = text.slice(prefix.length).replace(/^[\p{P}\s]+/u, '');
          completed.push(text);
          heardEcho.delete(i);
        }
      }
      if (completed.join('').trim()) emit(completed.join(' '));
    };
    value.onend = () => {
      if (valid()) {
        recognition = null;
        restart = setTimeout(() => {
          restart = undefined;
          listen(run);
        }, 200);
      }
    };
    value.onerror = (event) => {
      if (!valid()) return;
      if (event.error === 'phrases-not-supported' && browserHints) {
        browserHints = false;
        listen(run);
        return;
      }
      if (['network', 'service-not-allowed', 'language-not-supported'].includes(event.error)) {
        detachRecognition();
        recognitionType = undefined;
        void startCapture(run).catch((error) => {
          if (current(run)) fail(error);
        });
      } else if (event.error !== 'no-speech' && event.error !== 'aborted')
        fail(
          Error(
            event.error === 'not-allowed'
              ? '无法使用麦克风，请在当前设备允许麦克风权限。'
              : '语音识别失败，请重新开始通话。',
          ),
        );
    };
    try {
      value.start();
    } catch {
      detachRecognition();
      recognitionType = undefined;
      void startCapture(run).catch((error) => {
        if (current(run)) fail(error);
      });
    }
  }
  return {
    start(): Promise<void> {
      if (active) return starting ?? Promise.resolve();
      active = true;
      held = muted = false;
      noiseFloor = 0.005;
      const run = ++generation;
      browser.speechSynthesis?.getVoices?.();
      const nav = browser.navigator;
      const appleMobile = /iPhone|iPad|iPod/i.test(nav?.userAgent ?? '') ||
        (/Macintosh/i.test(nav?.userAgent ?? '') && nav.maxTouchPoints > 1);
      if (appleMobile && browser.speechSynthesis && browser.SpeechSynthesisUtterance) {
        // iOS WebKit clears its per-document speech restriction only inside
        // speak() during a user gesture. The answer arrives after that gesture.
        const primer = new browser.SpeechSynthesisUtterance(' ');
        primer.volume = 0;
        try { browser.speechSynthesis.speak(primer); } catch { /* Attempt normal playback on reply. */ }
      }
      recognitionType = /Electron\//.test(browser.navigator?.userAgent ?? '')
        ? undefined
        : (browser.SpeechRecognition ?? browser.webkitSpeechRecognition);
      const work = (async () => {
        try {
          if (recognitionType) listen(run);
          else await startCapture(run);
        } catch (error) {
          if (current(run)) {
            fail(error);
            throw error;
          }
        }
      })().finally(() => {
        if (starting === work) starting = null;
      });
      starting = work;
      return work;
    },
    stop() {
      active = false;
      generation++;
      starting = null;
      captureStarting = null;
      cleanup();
      state('idle');
    },
    // A user mute outlives automatic pause/resume and must not silence a reply.
    setMuted(value: boolean) {
      if (!active || muted === value) return;
      muted = value;
      enableMic(!held);
      if (muted) {
        detachRecognition();
        cancelTranscription();
        probe = undefined;
        probeCooldown = 0;
      } else if (!held) listen(generation);
    },
    pauseInput() {
      if (!active) return;
      held = true;
      detachRecognition();
      enableMic(false);
      cancelTranscription();
      silence();
      state('thinking');
    },
    resumeInput() {
      if (!active || !held) return;
      held = false;
      enableMic(true);
      listen(generation);
    },
    speak(text: string, onNaturalEnd?: () => void) {
      if (!active || !text.trim()) return;
      if (!browser.speechSynthesis || !browser.SpeechSynthesisUtterance) {
        fail(Error('此设备不支持语音播报，请使用支持语音的浏览器。'));
        return;
      }
      detachRecognition();
      cancelTranscription();
      silence();
      speaking = true;
      held = false;
      enableMic(true);
      playbackText = spokenWords(text);
      const run = generation,
        speech = ++speechGeneration;
      const utterance = new browser.SpeechSynthesisUtterance(text);
      setReplyVoice(
        utterance,
        browser.navigator?.language || 'zh-CN',
        browser.speechSynthesis.getVoices?.() ?? [],
      );
      let started = false, finished = false;
      const valid = () => current(run) && speech === speechGeneration && !finished;
      const blocked = () => {
        if (!valid()) return;
        silence();
        listen(run);
        state('listening', '系统没有开始播放，回复已保留。');
        options.onPlaybackBlocked?.();
      };
      utterance.onstart = () => {
        if (!valid()) return;
        started = true;
        clearTimeout(playbackStartTimer);
        playbackStartTimer = undefined;
        state('speaking');
      };
      utterance.onend = () => {
        if (!valid()) return;
        if (!started) return blocked();
        finished = true;
        clearTimeout(playbackStartTimer);
        resumeAfterSpeech(run);
        onNaturalEnd?.();
      };
      utterance.onerror = () => {
        if (!valid()) return;
        if (!started) return blocked();
        fail(Error('语音播报中断，请重新开始通话。'));
      };
      state('preparing');
      playbackStartTimer = setTimeout(blocked, 4000);
      try {
        browser.speechSynthesis.speak(utterance);
        if (valid() && recognitionType) listen(run);
      } catch {
        blocked();
      }
    },
    interrupt() {
      if (!active) return;
      if (held) return;
      const wasSpeaking = speaking;
      detachRecognition();
      silence();
      cancelTranscription();
      if (wasSpeaking) {
        speaking = true;
        resumeAfterSpeech(generation);
      } else listen(generation);
    },
  };
}
