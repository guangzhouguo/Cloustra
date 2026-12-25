import {computerAssetUrl} from '../computer-scope';

const model = '/assets/tools/dictation/vosk-small-cn-0.22.tgz';
const worker = '/assets/tools/dictation-engine/recognizer-0.0.8.js';

type Reply = {event: string; recognizerId?: string; result?: boolean | {text?: string}};

/** One workspace-owned Mandarin model per call. Each bounded PCM segment has its own recognizer. */
export class LocalSpeech {
  private readonly worker = new Worker(computerAssetUrl(worker));
  private readonly stopped = new AbortController();
  private readonly ready: Promise<void>;

  constructor() {
    this.worker.addEventListener('error', () => this.close());
    this.worker.addEventListener('messageerror', () => this.close());
    this.ready = this.exchange<void>(this.stopped.signal, (reply, resolve) => {
      if (reply.event === 'load' && reply.result === true) resolve();
      else if (reply.event === 'load' || reply.event === 'error') this.close();
    }, () => {
      this.worker.postMessage({action: 'set', key: 'logLevel', value: -1});
      this.worker.postMessage({action: 'load', modelUrl: new URL(computerAssetUrl(model), location.href).href});
    }, 120000);
  }

  async transcribe(wav: string, signal: AbortSignal): Promise<string> {
    await this.ready;
    signal.throwIfAborted();
    const bytes = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    const data = new Float32Array((bytes.length - 44) / 2);
    for (let i = 0; i < data.length; i++) data[i] = view.getInt16(44 + 2 * i, true);
    const recognizerId = crypto.randomUUID();
    let finishing = false;
    const words: string[] = [];
    try {
      return await this.exchange<string>(signal, (reply, resolve) => {
        if (reply.recognizerId !== recognizerId) return;
        if (reply.event === 'error') throw Error('本机语音识别中断，请重试。');
        if (!['result', 'partialresult'].includes(reply.event)) return;
        if (typeof reply.result === 'object' && reply.result?.text) words.push(reply.result.text);
        if (finishing) resolve(words.join(' ').trim());
        else {
          finishing = true;
          this.worker.postMessage({action: 'retrieveFinalResult', recognizerId});
        }
      }, () => {
        this.worker.postMessage({action: 'create', recognizerId, sampleRate: 16000});
        this.worker.postMessage({action: 'audioChunk', recognizerId, sampleRate: 16000, data}, [data.buffer]);
      }, 45000);
    } finally {
      if (!this.stopped.signal.aborted) this.worker.postMessage({action: 'remove', recognizerId});
    }
  }

  private exchange<T>(signal: AbortSignal, receive: (reply: Reply, resolve: (v: T) => void) => void,
    send: () => void, timeoutMs: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const stopped = this.stopped.signal;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        stopped.removeEventListener('abort', abort);
        this.worker.removeEventListener('message', message);
      };
      const abort = () => {cleanup(); reject(signal.reason ?? Error('中文语音包未能加载，请重新打开通话。'));};
      const message = ({data}: MessageEvent<Reply | undefined>) => {
        try {if (data) receive(data, value => {cleanup(); resolve(value);});}
        catch (error) {cleanup(); reject(error);}
      };
      const timer = setTimeout(abort, timeoutMs);
      if (signal.aborted || stopped.aborted) {abort(); return;}
      signal.addEventListener('abort', abort);
      stopped.addEventListener('abort', abort);
      this.worker.addEventListener('message', message);
      try {send();} catch (error) {cleanup(); reject(error);}
    });
  }

  close() {
    this.stopped.abort();
    this.worker.terminate();
  }
}
