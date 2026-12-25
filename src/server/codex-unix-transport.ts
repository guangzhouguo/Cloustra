import {EventEmitter} from 'node:events';
import {createConnection, type Socket} from 'node:net';
import WebSocket from 'ws';

// Match the desktop relay: a single history reply can include image bytes.
export const nativeRpcFrameBytes = 128 * 1024 * 1024;

/** One client of the desktop-owned runtime. Closing it disconnects only this client. */
export class CodexUnixTransport extends EventEmitter {
  readyState: number = WebSocket.CONNECTING;
  private readonly socket: Socket;

  constructor(socketPath: string) {
    super();
    const socket = createConnection({path: socketPath});
    this.socket = socket;
    socket.once('connect', () => {
      if (this.readyState !== WebSocket.CONNECTING) return;
      this.readyState = WebSocket.OPEN;
      this.emit('open');
    });
    socket.once('error', () => this.terminate());
    socket.once('close', () => this.terminate());
    socket.once('end', () => this.terminate());

    let fragments: Buffer[] = [];
    let length = 0;
    socket.on('data', (chunk: Buffer) => {
      let start = 0;
      while (start < chunk.length && this.readyState === WebSocket.OPEN) {
        const end = chunk.indexOf(10, start);
        const part = chunk.subarray(start, end < 0 ? chunk.length : end);
        length += part.length;
        if (length > nativeRpcFrameBytes) {
          this.terminate();
          return;
        }
        fragments.push(part);
        if (end < 0) break;
        if (length) this.emit('message', Buffer.concat(fragments, length));
        fragments = [];
        length = 0;
        start = end + 1;
      }
    });
  }

  send(line: string, callback?: (error?: Error | null) => void): void {
    this.socket.write(line + '\n', callback);
  }

  terminate(): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.socket.destroy();
    this.emit('close');
  }
}
