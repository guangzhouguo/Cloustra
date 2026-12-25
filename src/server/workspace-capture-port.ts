import { Worker } from 'node:worker_threads';
import { serialize } from 'node:v8';
import type { SessionDetail, SessionHistoryPage } from '../shared/types.js';

export type WorkspaceCaptureCommand =
  | { method: 'capture' | 'captureKnown'; args: [SessionDetail] }
  | { method: 'capturePage'; args: [SessionHistoryPage, string?] };

interface PendingWrite {
  bytes: number;
  resolve: () => void;
  reject: (error: Error) => void;
}

const unavailable = () => Object.assign(Error('App 会话记录暂不可保存。'), { status: 503 });

/** The worker's message port delivers writes and the final close in FIFO order. */
export class WorkspaceCapturePort {
  private worker?: Worker;
  private readonly pending = new Map<number, PendingWrite>();
  private bytes = 0;
  private sequence = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private stopping?: Promise<number>;
  private closing?: Promise<void>;

  constructor(private filename: string) {}

  async request(command: WorkspaceCaptureCommand): Promise<void> {
    if (this.stopping) await this.stopping;
    if (this.closing || this.pending.size >= 32) throw unavailable();
    const packet = serialize(command);
    if (this.bytes + packet.byteLength > 64 * 1024 * 1024) throw unavailable();

    const worker = this.worker ?? this.start();
    const id = ++this.sequence;
    return new Promise<void>((resolve, reject) => {
      this.pending.set(id, { bytes: packet.byteLength, resolve, reject });
      this.bytes += packet.byteLength;
      worker.ref();
      if (!this.timer) this.armDeadline(worker);
      try {
        worker.postMessage({ id, packet }, [packet.buffer as ArrayBuffer]);
      } catch {
        this.stopFailedWorker(worker);
      }
    });
  }

  private start(): Worker {
    const source = import.meta.url.endsWith('.ts');
    const url = new URL(source ? './workspace-capture-worker.ts' : './workspace-capture-worker.js', import.meta.url);
    const worker = new Worker(url, { workerData: { filename: this.filename }, execArgv: source ? ['--import', 'tsx'] : [] });
    this.worker = worker;
    worker.on('message', ({ id, error }: { id: number; error?: string }) => {
      const write = this.pending.get(id);
      if (!write || this.worker !== worker) return;
      this.pending.delete(id);
      this.bytes -= write.bytes;
      if (error) write.reject(unavailable());
      else write.resolve();

      if (this.pending.size || this.closing) this.armDeadline(worker);
      else {
        clearTimeout(this.timer);
        this.timer = undefined;
        worker.unref();
      }
    });
    worker.once('error', () => this.stopFailedWorker(worker));
    worker.once('exit', () => {
      if (this.worker === worker) this.releaseWorker();
    });
    return worker;
  }

  private armDeadline(worker: Worker) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.stopFailedWorker(worker), 30_000);
  }

  private releaseWorker() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.worker = undefined;
    for (const write of this.pending.values()) write.reject(unavailable());
    this.pending.clear();
    this.bytes = 0;
  }

  private stopFailedWorker(worker: Worker) {
    if (this.worker !== worker) return;
    this.releaseWorker();
    // A later independent call can start a new worker after this one has exited.
    const stopped = worker.terminate();
    this.stopping = stopped;
    void stopped.then(() => { if (this.stopping === stopped) this.stopping = undefined; });
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    const worker = this.worker;
    if (!worker) return this.closing = Promise.resolve(this.stopping).then(() => {});
    this.closing = new Promise<void>(resolve => worker.once('exit', () => resolve()));
    worker.ref();
    this.armDeadline(worker);
    try { worker.postMessage({ close: true }); }
    catch { this.stopFailedWorker(worker); }
    return this.closing;
  }
}
