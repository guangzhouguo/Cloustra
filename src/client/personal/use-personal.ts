import {useCallback, useEffect, useRef, useState} from 'react';
import {apiGet, apiPost, ApiResponseError, captureAccessCheck, errorText} from '../api';
import type {
  ChangeResult,
  PersonalArea,
  PersonalChange,
  PersonalPages,
  PersonalQuery,
} from '../../shared/personal/domain';
export function usePersonal<A extends PersonalArea>(area: A, ready: boolean, query: PersonalQuery) {
  const [data, setData] = useState<PersonalPages[A]>(),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [revision, setRevision] = useState(0);
  const current = useRef(''),
    task = useRef<AbortController | null>(null);
  const params = new URLSearchParams(
    Object.entries(query).filter((pair): pair is [string, string] => !!pair[1]),
  ).toString();
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  useEffect(() => {
    if (!ready) {
      setData(undefined);
      setBusy(false);
      current.current = '';
      return;
    }
    const abort = new AbortController(),
      check = captureAccessCheck(abort.signal);
    let seq = 0;
    async function read() {
      const n = ++seq;
      setLoading(true);
      try {
        const result = await apiGet<PersonalPages[A]>('/api/personal/' + area + '?' + params, abort.signal);
        check();
        if (seq !== n) return;
        if (current.current && current.current !== result.archive) {
          task.current?.abort();
          task.current = null;
          setBusy(false);
          setNotice('');
          window.dispatchEvent(new Event('personal-archive-changed'));
          return;
        }
        current.current = result.archive;
        setData(result);
      } catch (e) {
        if (!abort.signal.aborted && n === seq) {
          setData(undefined);
          setError(
            e instanceof ApiResponseError && e.status === 404 ? '所选主机需要更新后才能打开此应用。' : errorText(e),
          );
        }
      } finally {
        if (!abort.signal.aborted && n === seq) setLoading(false);
      }
    }
    const focus = () => {
      if (!document.hidden) void read();
    };
    void read();
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => {
      abort.abort();
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', focus);
    };
  }, [ready, params, area, revision]);
  useEffect(
    () => () => {
      task.current?.abort();
      task.current = null;
    },
    [area, ready],
  );
  async function run(job: (signal: AbortSignal, check: () => void) => Promise<string | void>) {
    if (!data || !ready || task.current) return false;
    const abort = new AbortController(),
      base = captureAccessCheck(abort.signal),
      archive = data.archive;
    const check = () => {
      base();
      if (archive !== current.current) throw Error('档案发生变化，请重新打开。');
    };
    task.current = abort;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      check();
      const message = await job(abort.signal, check);
      check();
      if (message) setNotice(message);
      refresh();
      return true;
    } catch (e) {
      if (!abort.signal.aborted) {
        setError(errorText(e));
        refresh();
      }
      return false;
    } finally {
      if (task.current === abort) {
        task.current = null;
        setBusy(false);
      }
    }
  }
  const post = (change: PersonalChange, signal: AbortSignal, requestId = crypto.randomUUID()) =>
    apiPost<ChangeResult>('/api/personal/' + area, {archive: data!.archive, requestId, change}, 30000, signal);
  const change = (value: PersonalChange, message = '已保存。') =>
    run(async (signal) => {
      await post(value, signal);
      return message;
    });
  return {area, data, error, notice, busy, loading, run, post, change, refresh, setNotice, setError};
}
export type PersonalApi<A extends PersonalArea> = ReturnType<typeof usePersonal<A>>;
