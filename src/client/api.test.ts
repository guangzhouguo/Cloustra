import {legacyUploadFetch} from '../../tests/legacy-upload-fixture';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiGet, apiPost, ApiResponseError, errorText, setAccessMode, setToken, uploadAttachment } from './api';

afterEach(() => { vi.restoreAllMocks();vi.unstubAllGlobals(); setToken(''); setAccessMode('local'); });

describe('local service requests', () => {
  it('attaches the in-memory token to mutations and uses same-origin credentials', async () => {
    const requests: Request[] = [];
    vi.stubGlobal('fetch',legacyUploadFetch( async (url: string, init: RequestInit) => {
      requests.push(new Request(`http://localhost${url}`, init));
      return Response.json({ model: 'deepseek-v4-pro' });
    }));
    setToken('test-only-token');
    await apiPost('/api/settings', { model: 'deepseek-v4-pro' });
    expect(requests[0].headers.get('X-Butler-Token')).toBe('test-only-token');
    expect(requests[0].credentials).toBe('same-origin');
    expect(await requests[0].json()).toEqual({ model: 'deepseek-v4-pro' });
  });

  it('keeps uploaded filenames encoded and sends the original file bytes', async () => {
    let sent: Request | undefined;
    vi.stubGlobal('fetch',legacyUploadFetch( async (url: string, init: RequestInit) => {
      sent = new Request(`http://localhost${url}`, init);
      return Response.json({ id: 'attachment' });
    }));
    setToken('test-only-token');
    await uploadAttachment(new File(['image bytes'], '计算结果.png', { type: 'image/png' }));
    expect(sent!.headers.get('X-File-Name')).toBe(encodeURIComponent('计算结果.png'));
    expect(sent!.headers.get('X-Butler-Token')).toBe('test-only-token');
    expect(await sent!.text()).toBe('image bytes');
  });

  it('reports a failed dispatch without automatically retrying it', async () => {
    const fetcher = vi.fn(async () => Response.json({ error: '服务暂时不可用' }, { status: 503 }));
    vi.stubGlobal('fetch',legacyUploadFetch( fetcher));
    setToken('test-only-token');
    await expect(apiPost('/api/chat', { text: 'test' })).rejects.toThrow('服务暂时不可用');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not send a mutation before bootstrap establishes a token', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch',legacyUploadFetch( fetcher));
    await expect(apiPost('/api/chat', {})).rejects.toThrow('连接');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps a temporary local read failure available for retry without displaying a connection alert', async () => {
    const fetcher = vi.fn(async () => Response.json({ error: 'service unavailable' }, { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    setAccessMode('local');
    const error = await apiGet('/api/workspace/town-layout').catch(cause => cause);
    expect(error).toBeInstanceOf(ApiResponseError);
    expect(error).toMatchObject({ status: 503, message: 'service unavailable' });
    expect(errorText(error)).toBe('');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('retains actionable failures for writes, access denial and remote reads', async () => {
    setToken('fixture-token');
    let status = 503;
    vi.stubGlobal('fetch', async () => Response.json({ error: 'actionable failure' }, { status }));
    expect(errorText(await apiPost('/api/settings', {}).catch(cause => cause))).toBe('actionable failure');
    status = 403;
    expect(errorText(await apiGet('/api/workspace/town-layout').catch(cause => cause))).toBe('actionable failure');
    setAccessMode('remote');
    status = 503;
    expect(errorText(await apiGet('/api/workspace/town-layout').catch(cause => cause))).toBe('actionable failure');
  });

  it('allows read requests before bootstrap', async () => {
    vi.stubGlobal('fetch',legacyUploadFetch( async () => Response.json({ csrfToken: 'bootstrap-token' })));
    await expect(apiGet('/api/bootstrap')).resolves.toEqual({ csrfToken: 'bootstrap-token' });
  });
});
