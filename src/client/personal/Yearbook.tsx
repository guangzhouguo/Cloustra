import {uiText} from '../language';
import {useState} from 'react';
import {
  eventKinds,
  localDay,
  type MediaInput,
  type PersonalQuery,
  type YearEvent,
  type YearCaption,
} from '../../shared/personal/domain';
import {usePersonal, type PersonalApi} from './use-personal';
import {mediaFile} from './import-data';
import {csv, download, yearHtml} from './export';
import {Assistant, Empty, Feedback, Field, Original, Pager, Panel, resultText} from './ui';
function HistoryImport({api}: {api: PersonalApi<'yearbook'>}) {
  const [source, setSource] = useState<'Spotify' | 'Netflix' | '阅读或影音'>('Spotify'),
    [order, setOrder] = useState<'mdy' | 'dmy' | 'ymd'>('mdy'),
    [batch, setBatch] = useState<MediaInput[]>([]),
    [summary, setSummary] = useState(''),
    [progress, setProgress] = useState(0);
  function read(file: File) {
    void api.run(async (_, check) => {
      const b = await mediaFile(file, source, order);
      check();
      setBatch(b.items);
      setSummary(file.name + ' · 识别 ' + b.items.length + ' 条，跳过 ' + b.skipped + ' 行');
      setProgress(0);
      return '请核对日期和来源后导入。';
    });
  }
  async function commit() {
    await api.run(async (signal, check) => {
      const sums = {added: 0, updated: 0, unchanged: 0};
      for (let i = 0; i < batch.length; i += 100) {
        const r = await api.post({kind: 'media', items: batch.slice(i, i + 100)}, signal);
        check();
        setProgress(Math.min(i + 100, batch.length));
        for (const k of ['added', 'updated', 'unchanged'] as const) sums[k] += r[k];
      }
      setBatch([]);
      setSummary('');
      return resultText(sums);
    });
  }
  return (
    <Panel title={uiText('导入音乐、观影与阅读历史')}>
      <div className="pa-filters">
        <Field label={uiText('文件来源')}>
          <select
            value={source}
            onChange={(e) => {
              setSource(e.target.value as typeof source);
              setBatch([]);
              setSummary('');
            }}
          >
            <option>Spotify</option>
            <option>Netflix</option>
            <option value="阅读或影音">{uiText('阅读或影音')}</option>
          </select>
        </Field>
        {source !== 'Spotify' && (
          <Field label={uiText('斜线日期顺序')}>
            <select
              value={order}
              onChange={(e) => {
                setOrder(e.target.value as typeof order);
                setBatch([]);
                setSummary('');
              }}
            >
              <option value="mdy">{uiText('月 / 日 / 年')}</option>
              <option value="dmy">{uiText('日 / 月 / 年')}</option>
              <option value="ymd">{uiText('年 / 月 / 日')}</option>
            </select>
          </Field>
        )}
        <label className="pa-upload">{uiText('选择历史文件')}<input
            type="file"
            aria-label={uiText('选择历史文件')}
            accept={source === 'Spotify' ? '.json' : '.csv,.tsv,.xlsx'}
            disabled={api.busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) read(f);
            }}
          />
        </label>
      </div>
      {source === 'Spotify' ? (
        <p>{uiText('可选择流媒体播放历史 JSON，保留原播放时间和已提供的播放时长。')}{' '}
          <Original url="https://support.spotify.com/uk/article/understanding-your-data/" label={uiText('Spotify 导出说明')} />
        </p>
      ) : source === 'Netflix' ? (
        <p>{uiText('选择个人资料的观看记录 CSV，核对预览中的月和日。')}{' '}
          <Original url="https://help.netflix.com/zh-cn/node/101917" label={uiText('Netflix 观看记录说明')} />
        </p>
      ) : (
        <p>{uiText('使用带日期和标题的记录文件。')}{' '}
          <button
            onClick={() =>
              download(
                '阅读影音模板.csv',
                csv([['日期', '标题', '类型', '作者', '来源', '记录ID', '原链接']]),
                'text/csv;charset=utf-8',
              )
            }
          >{uiText('下载模板')}</button>
        </p>
      )}
      {summary && (
        <div className="pa-inset">
          <strong>{summary}</strong>
          {batch.slice(0, 5).map((r, i) => (
            <div key={i}>
              {r.day} · {r.title} · {r.source}
            </div>
          ))}
          {progress > 0 && <p>{uiText('已处理 ')}{progress}{uiText(' 条')}</p>}
          {batch.length > 0 && (
            <button className="primary" disabled={api.busy} onClick={() => void commit()}>{uiText('确认导入 ')}{batch.length}{uiText(' 条')}</button>
          )}
        </div>
      )}
    </Panel>
  );
}
export default function Yearbook({ready}: {ready: boolean}) {
  const [query, setQuery] = useState<PersonalQuery>({}),
    [offset, setOffset] = useState(0),
    [importing, setImporting] = useState(false),
    [draft, setDraft] = useState<{key: string; items: YearEvent[]; captions: YearCaption[]; revision: string}>(),
    [sources, setSources] = useState(false),
    [amounts, setAmounts] = useState(false);
  const api = usePersonal('yearbook', ready, {...query, offset: String(offset)}),
    d = api.data,
    year = d?.year ?? localDay().slice(0, 4);
  const key = (d?.archive ?? '') + year,
    active = draft?.key === key ? draft : undefined;
  const picks = active?.items ?? d?.selection.items ?? [],
    captions = active?.captions ?? d?.selection.captions ?? [],
    revision = active?.revision ?? d?.selection.modified ?? '';
  function edit(items: YearEvent[], notes: YearCaption[]) {
    setDraft({key, items, captions: notes.filter((c) => items.some((e) => e.id === c.id)), revision});
  }
  async function save() {
    if (
      await api.change(
        {kind: 'selection', year, ids: picks.map((e) => e.id), captions, revision},
        '选集已保存到这台主机。',
      )
    )
      setDraft(undefined);
  }
  function filter(p: PersonalQuery) {
    setQuery((v) => ({...v, ...p}));
    setOffset(0);
  }
  function pick(e: YearEvent) {
    if (!picks.some((v) => v.id === e.id) && picks.length >= 120) {
      api.setError('每年可保存 120 条精选记录。');
      return;
    }
    edit(picks.some((v) => v.id === e.id) ? picks.filter((v) => v.id !== e.id) : [...picks, e], captions);
  }
  const counts = d?.months.map((m) => Object.values(m.counts).reduce((a, b) => a + b, 0)) ?? [],
    max = Math.max(1, ...counts);
  return (
    <>
      <div className="pa-actions">
        <select aria-label={uiText('年鉴年份')} value={year} onChange={(e) => filter({year: e.target.value, month: undefined})}>
          {[...new Set([year, ...(d?.years ?? [])])]
            .sort()
            .reverse()
            .map((y) => (
              <option key={y} value={y}>
                {y}{uiText(' 年')}</option>
            ))}
        </select>
        <button aria-pressed={importing} onClick={() => setImporting(!importing)}>{uiText('导入影音与阅读')}</button>
      </div>
      <Feedback {...api} />
      {d && (
        <div className="pa-stack" key={d.archive}>
          {importing && <HistoryImport api={api} />}
          <Panel title={year + uiText(' 年的记录')} action={<small>{counts.reduce((a, b) => a + b, 0)}{uiText(' 条')}</small>}>
            <div className="pa-months">
              {d.months.map((m, i) => (
                <button
                  key={m.month}
                  className="pa-month"
                  aria-label={m.month + '，' + counts[i] + uiText(' 条记录')}
                  aria-pressed={query.month === m.month}
                  onClick={() => filter({month: query.month === m.month ? undefined : m.month})}
                >
                  <b>{counts[i]}</b>
                  <span aria-hidden="true">
                    <i style={{height: (counts[i] / max) * 100 + '%'}} />
                  </span>
                  <small>{i + 1}{uiText('月')}</small>
                </button>
              ))}
            </div>
            <div className="pa-actions">
              {eventKinds.map((kind) => {
                const sum = d.months.reduce((n, m) => n + (m.counts[kind] ?? 0), 0);
                return (
                  sum > 0 && (
                    <button
                      key={kind}
                      aria-pressed={query.category === kind}
                      onClick={() => filter({category: query.category === kind ? undefined : kind})}
                    >
                      {uiText(kind)} {sum}
                    </button>
                  )
                );
              })}
            </div>
            {d.undated > 0 && <p>{d.undated}{uiText(' 条行程缺少日期，暂未计入各年。')}</p>}
          </Panel>
          <div className="pa-split">
            <Panel title={query.month ? query.month + uiText(' 时间线') : uiText('全年时间线')} action={<small>{d.matches}{uiText(' 条')}</small>}>
              <div className="pa-filters">
                <input
                  type="search"
                  aria-label={uiText('搜索年鉴记录')}
                  placeholder={uiText('搜索标题、来源或创作者')}
                  value={query.q ?? ''}
                  onChange={(e) => filter({q: e.target.value})}
                />
                {(query.month || query.category || query.q) && (
                  <button
                    onClick={() => {
                      setQuery({year});
                      setOffset(0);
                    }}
                  >{uiText('清除筛选')}</button>
                )}
              </div>
              {!d.items.length && <Empty>{uiText('这个范围还没有记录。已有行程、收藏和账本会按原日期出现在这里。')}</Empty>}
              {d.items.map((e) => (
                <article className="pa-event" key={e.id}>
                  <div>
                    <time>{e.day}</time>
                    <span className="pa-tag">{e.kind}</span>
                  </div>
                  <h3>{e.title}</h3>
                  <p>
                    {e.detail}
                    {e.duration != null
                      ? uiText(' · 播放 ') +
                        Math.floor(e.duration / 60000) +
                        uiText(' 分 ') +
                        Math.round((e.duration % 60000) / 1000) +
                        uiText(' 秒')
                      : ''}
                  </p>
                  <div className="pa-actions">
                    <details>
                      <summary>{uiText('查看原始记录')}</summary>
                      <div className="pa-inset">
                        {(e.proof ?? []).map((v, i) => (
                          <div key={i}>{v}</div>
                        ))}
                        <Original url={e.url} />
                      </div>
                    </details>
                    <label className="pa-check">
                      <input type="checkbox" checked={picks.some((p) => p.id === e.id)} onChange={() => pick(e)} />{uiText('选入年鉴')}</label>
                  </div>
                </article>
              ))}
              <Pager offset={offset} total={d.matches} onChange={setOffset} />
            </Panel>
            <div className="pa-stack">
              <Panel title={uiText('我的年鉴选集')} action={<small>{picks.length}{uiText(' 条')}</small>}>
                <p>{uiText('勾选时间线中的记录，生成可离线打开的年鉴网页。')}</p>
                {picks.map((e) => (
                  <div className="pa-selection" key={e.id}>
                    <span>
                      {e.day} · {e.title}
                      {captions.some((c) => c.id === e.id) && (
                        <small>{captions.find((c) => c.id === e.id)?.text}</small>
                      )}
                    </span>
                    <button aria-label={uiText('移除 ') + e.title} onClick={() => pick(e)}>{uiText('移除')}</button>
                  </div>
                ))}
                <label className="pa-check">
                  <input type="checkbox" checked={sources} onChange={(e) => setSources(e.target.checked)} />{uiText('包含原网页链接')}</label>
                <label className="pa-check">
                  <input type="checkbox" checked={amounts} onChange={(e) => setAmounts(e.target.checked)} />{uiText('包含订单净额')}</label>
                <div className="pa-actions">
                  <button disabled={!active || api.busy} onClick={() => void save()}>{uiText('保存选集')}</button>
                  {active && <button onClick={() => setDraft(undefined)}>{uiText('恢复已保存选集')}</button>}
                  <button
                    className="primary"
                    disabled={!picks.length || api.busy}
                    onClick={() => {
                      download(
                        year + '个人年鉴.html',
                        yearHtml(year, picks, sources, amounts, captions),
                        'text/html;charset=utf-8',
                      );
                      api.setNotice('已导出所选 ' + picks.length + ' 条记录。');
                    }}
                  >{uiText('导出年鉴网页')}</button>
                </div>
              </Panel>
              <Assistant
                key={year + d.archive}
                api={api}
                year={year}
                rows={picks}
                apply={async (s) => {
                  edit(picks, [
                    ...captions.filter((c) => c.id !== s.id),
                    {id: s.id, text: s.text, evidence: s.evidence},
                  ]);
                  return true;
                }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
