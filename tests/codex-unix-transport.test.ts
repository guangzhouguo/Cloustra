import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer, type Socket} from 'node:net';
import {join} from 'node:path';
import {expect, it} from 'vitest';
import {CodexUnixTransport} from '../src/server/codex-unix-transport.js';

it('keeps the connection usable after a large native history frame', async () => {
  const directory = await mkdtemp('/tmp/cu-');
  const path = join(directory, 'backend.sock');
  const server = createServer();
  let peer: Socket | undefined;
  let transport: CodexUnixTransport | undefined;
  try {
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const connected = once(server, 'connection');
    transport = new CodexUnixTransport(path);
    await once(transport, 'open');
    [peer] = await connected as [Socket];
    // Images and tool results can exceed the old 8 MiB cap in one RPC reply.
    const history = JSON.stringify({id: 1, result: {text: 'x'.repeat(9 * 1024 * 1024)}});
    const frames: Buffer[] = [];
    const received = new Promise<string>((resolve) => {
      transport!.on('message', (data: Buffer) => {frames.push(data); if (frames.length === 2) resolve('received');});
      transport!.once('close', () => resolve('closed'));
    });
    peer.on('error', () => {});
    peer.write(history + '\n{"id":2,"result":{"model":"fixture"}}\n');
    expect(await received).toBe('received');
    expect(frames[0].toString()).toBe(history);
    expect(JSON.parse(frames[1].toString())).toEqual({id: 2, result: {model: 'fixture'}});
  } finally {
    transport?.terminate();
    peer?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, {recursive: true, force: true});
  }
});

it('exchanges newline-delimited RPC frames over a Unix socket and closes once on disconnect', async () => {
  const directory = await mkdtemp('/tmp/cu-');
  const path = join(directory, 'backend.sock');
  const server = createServer();
  let peer: Socket | undefined;
  let transport: CodexUnixTransport | undefined;
  try {
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const connected = once(server, 'connection');
    transport = new CodexUnixTransport(path);
    await once(transport, 'open');
    [peer] = await connected as [Socket];
    const received = once(peer, 'data');
    transport.send('{"id":1}');
    expect((await received)[0].toString()).toBe('{"id":1}\n');

    const frames: string[] = [];
    transport.on('message', (data: Buffer) => frames.push(data.toString()));
    let closes = 0;
    transport.on('close', () => closes++);
    const closed = once(transport, 'close');
    const reply = Buffer.from('{"text":"你好"}\n{"id":2}\n');
    const split = reply.indexOf('你') + 1;
    peer.write(reply.subarray(0, split));
    peer.end(reply.subarray(split));
    await closed;
    transport.terminate();
    expect(frames).toEqual(['{"text":"你好"}', '{"id":2}']);
    expect(closes).toBe(1);
  } finally {
    transport?.terminate();
    peer?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, {recursive: true, force: true});
  }
});
