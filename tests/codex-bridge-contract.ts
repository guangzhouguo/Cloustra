import {expect, it, vi} from 'vitest';
import type WebSocket from 'ws';
import type {CodexBridge} from '../src/server/codex-platform.js';

interface PeerFixture {
  bridge: CodexBridge;
  received: Record<string, unknown>[];
  notifications: {method: string; params?: unknown}[];
  peer: WebSocket;
  setHandler(fn: (message: Record<string, any>, socket: WebSocket) => boolean): void;
}

// Exercise the same contract over each platform's actual transport fixture.
export function bridgeContract(fixture: () => Promise<PeerFixture>) {
  it('resubscribes after a close and maps legacy approvals to the original thread', async () => {
    const f = await fixture();
    await Promise.all([f.bridge.subscribeThread('a'), f.bridge.subscribeThread('a')]);
    f.peer.send(JSON.stringify({method:'thread/closed', params:{threadId:'a'}}));
    await vi.waitFor(() => expect(f.notifications.some(n => n.method === 'thread/closed')).toBe(true));
    await f.bridge.subscribeThread('a');
    expect(f.received.filter(m => m.method === 'thread/resume')).toHaveLength(2);
    f.peer.send(JSON.stringify({id:8, method:'execCommandApproval', params:{conversationId:'a'}}));
    await vi.waitFor(() => expect(f.bridge.pendingServerRequests('a')).toHaveLength(1));
    const prompt = f.bridge.pendingServerRequests('a')[0];
    await expect(f.bridge.respondToServerRequest('b', prompt.id, {})).rejects.toMatchObject({delivery:'not-sent'});
    expect(f.received.some(m => m.id === 8)).toBe(false);
    await f.bridge.respondToServerRequest('a', prompt.id, {decision:'decline'});
    await vi.waitFor(() => expect(f.received.filter(m => m.id === 8)).toHaveLength(1));
  });

  it('ignores a late resume reply for an already closed subscription', async () => {
    const f = await fixture();
    f.setHandler((m, peer) => {
      if (m.method !== 'thread/resume') return false;
      peer.send(JSON.stringify({method:'thread/closed', params:{threadId:'a'}}));
      peer.send(JSON.stringify({id:m.id, result:{thread:{id:'a'}}}));
      return true;
    });
    await expect(f.bridge.subscribeThread('a')).rejects.toMatchObject({delivery:'not-sent'});
    expect(f.notifications.some(n => n.method === 'butler/threadSnapshot')).toBe(false);
  });

  it('does not submit to a replacement connection after an asynchronous guard', async () => {
    const f = await fixture();
    const beforeSend = vi.fn();
    f.bridge.configureInferenceGuard!(async () => {
      f.peer.terminate();
      await vi.waitFor(() => expect(f.notifications.some(n => n.method === 'butler/connectionClosed')).toBe(true));
      expect((await f.bridge.status()).canSend).toBe(true);
    });
    await expect(f.bridge.request('turn/steer', {threadId:'a'}, {beforeSend})).rejects.toMatchObject({delivery:'not-sent'});
    expect(beforeSend).not.toHaveBeenCalled();
    expect(f.received.some(m => m.method === 'turn/steer')).toBe(false);
  });

  it('never takes the writer of an orchestration-owned thread', async () => {
    const f = await fixture();
    f.setHandler((m, peer) => {
      if (m.method !== 'thread/read') return false;
      peer.send(JSON.stringify({id:m.id, result:{thread:{id:'private-task', originator:'mac_butler_orchestration'}}}));
      return true;
    });
    await expect(f.bridge.subscribeThread('private-task')).rejects.toMatchObject({delivery:'not-sent'});
    await expect(f.bridge.request('thread/resume', {threadId:'private-task'})).rejects.toMatchObject({delivery:'not-sent'});
    expect(f.received.some(m => m.method === 'thread/resume')).toBe(false);
  });

  it('reads a history reply over 8 MiB and continues receiving deltas', async () => {
    const f = await fixture();
    const bytes = 8 * 1024 * 1024 + 1;
    f.setHandler((m, peer) => {
      if (m.method !== 'thread/read') return false;
      peer.send(JSON.stringify({id:m.id, result:{thread:{id:'a', text:'x'.repeat(bytes)}}}));
      peer.send(JSON.stringify({method:'item/agentMessage/delta', params:{threadId:'a', delta:'ok'}}));
      return true;
    });
    const result = await f.bridge.request<{thread:{text:string}}>('thread/read', {threadId:'a'});
    expect(result.thread.text.length).toBe(bytes);
    await vi.waitFor(() => expect(f.notifications).toContainEqual({method:'item/agentMessage/delta', params:{threadId:'a', delta:'ok'}}));
  });
}
