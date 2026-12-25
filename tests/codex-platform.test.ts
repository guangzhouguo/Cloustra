import { describe, expect, it, vi } from 'vitest';
import { MacCodexDaemonBridge } from '../src/server/mac-codex-daemon-bridge.js';
import { WindowsCodexRpcBridge } from '../src/server/windows-codex-bridge.js';
import { CodexRpcError, explainResumeConflict } from '../src/server/codex-bridge.js';
import { LinuxCodexRpcBridge } from '../src/server/linux-codex-bridge.js';
import { createCodexBridge } from '../src/server/codex-platform.js';

describe('Codex platform selection', () => {
  it.each(['linux','win32','darwin'] as const)('only identifies a matching %s resume rejection as a writer conflict',platform=>{
    const original=new CodexRpcError(-32600,'thread abc already has an active writer');
    const conflict=explainResumeConflict(original,'thread/resume',{threadId:'abc'},platform);
    expect(conflict).toMatchObject({delivery:'not-sent',message:expect.stringContaining('占用')});
    expect(conflict.message).not.toContain('abc');
    expect(explainResumeConflict(original,'thread/resume',{threadId:'different'},platform)).toBe(original);
    expect(explainResumeConflict(original,'thread/queue/add',{threadId:'abc'},platform)).toBe(original);
    const other=new CodexRpcError(-32603,original.message);
    expect(explainResumeConflict(other,'thread/resume',{threadId:'abc'},platform)).toBe(other);
  });
  it('selects the Mac daemon independently of the legacy Sidecar and never handles managed quota as personal', async()=>{
    const direct=createCodexBridge({platform:'darwin',dataDir:'/unused'});
    vi.stubEnv('MAC_BUTLER_CODEX_TRANSPORT','sidecar');
    const legacy=createCodexBridge({platform:'darwin',dataDir:'/unused'});
    try {
      expect(direct.startMissingDaemon).toBeTypeOf('function');
      expect(direct.nativeAppCapabilities).toBeTypeOf('function');
      expect(direct.nativeAppTool).toBeTypeOf('function');
      expect(direct.configureInferenceRouter).toBeUndefined();
      expect(direct.coordinatedRouting?.()).toBe(false);
      for(const inferenceSource of ['owner-brain','group-pool'] as const)
        await expect(direct.request('thread/queue/add',{}, {inferenceSource})).rejects.toMatchObject({delivery:'not-sent'});
      expect(legacy).toBeInstanceOf(MacCodexDaemonBridge);
      expect(legacy.configureInferenceRouter).toBeUndefined();
    } finally { vi.unstubAllEnvs();await direct.close();await legacy.close(); }
  });
  it('defaults to daemon even on stable when startup detection is unavailable',async()=>{
    vi.stubEnv('MAC_BUTLER_RELEASE_CHANNEL','stable');
    vi.stubEnv('MAC_BUTLER_CODEX_TRANSPORT',undefined);
    try {
      const bridge=createCodexBridge({platform:'darwin',dataDir:'/unused'});
      try { expect(bridge).toBeInstanceOf(MacCodexDaemonBridge); } finally {await bridge.close();}
    } finally {vi.unstubAllEnvs();}
  });
  it('selects a platform-specific daemon bridge by default in development', () => {
    const mac = createCodexBridge({ dataDir: '/unused', platform: 'darwin' });
    const linux = createCodexBridge({ dataDir: '/unused', platform: 'linux' });
    expect(mac).toBeInstanceOf(MacCodexDaemonBridge);
    expect(linux).toBeInstanceOf(LinuxCodexRpcBridge);
    const windows = createCodexBridge({ dataDir: '/unused', platform: 'win32' });
    expect(windows).toBeInstanceOf(WindowsCodexRpcBridge);
    windows.close();
    mac.close(); linux.close();
  });
  it('does not silently use Mac activation on an unsupported platform', () => {
    expect(() => createCodexBridge({ dataDir: '/unused', platform: 'freebsd' })).toThrow(/不支持/);
  });
});
