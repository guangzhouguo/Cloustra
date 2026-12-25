import {strToU8, zipSync} from 'fflate';
import {apiGet, apiPost} from '../api';
import {
  fileKinds,
  moneyInput,
  type ClaimsPage,
  type FileMeta,
  type YearEvent,
  type YearCaption,
} from '../../shared/personal/domain';
import {hex} from './import-data';
const blockSize = 48 * 1024;
export function download(name: string, value: BlobPart | Uint8Array, mime: string) {
  const part = value instanceof Uint8Array ? new Uint8Array(value).buffer : value;
  const url = URL.createObjectURL(new Blob([part], {type: mime})),
    a = document.createElement('a');
  a.href = url;
  a.download = filename(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export const filename = (value: string) =>
  value
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 165) || '文件';
export function csv(rows: (string | number)[][]) {
  return (
    '\uFEFF' +
    rows
      .map((row) =>
        row
          .map((raw) => {
            let cell = String(raw);
            if (typeof raw === 'string' && /^\s*[=+@\x2d\t\r]/.test(cell)) cell = "'" + cell;
            return '"' + cell.replace(/"/g, '""') + '"';
          })
          .join(','),
      )
      .join('\r\n')
  );
}
export async function putFile(archive: string, file: File, signal: AbortSignal, check: () => void): Promise<FileMeta> {
  if (file.size <= 0 || file.size > 12 * 1024 * 1024) throw Error('票据原件需在 12 MB 以内。');
  const ext = file.name.toLowerCase().split('.').at(-1),
    mime = {pdf: fileKinds[0], png: fileKinds[1], jpg: fileKinds[2], jpeg: fileKinds[2], ofd: fileKinds[3]}[ext ?? ''];
  if (!mime) throw Error('请选择 PDF、PNG、JPEG 或 OFD 原件。');
  const bytes = new Uint8Array(await file.arrayBuffer()),
    hash = hex(await crypto.subtle.digest('SHA-256', bytes));
  for (let start = 0; start < bytes.length; start += blockSize) {
    check();
    const data = btoa(String.fromCharCode(...bytes.subarray(start, start + blockSize)));
    const r = await apiPost<{complete: boolean}>(
      '/api/personal/claims/file',
      {archive, requestId: crypto.randomUUID(), hash, size: file.size, index: start / blockSize, data},
      30000,
      signal,
    );
    if (r.complete) break;
  }
  check();
  return {name: filename(file.name), size: file.size, mime, hash};
}
export async function getFile(archive: string, file: FileMeta, signal: AbortSignal, check: () => void) {
  const bytes = new Uint8Array(file.size);
  for (let i = 0; i < bytes.length; i += blockSize) {
    check();
    const r = await apiGet<{data: string; size: number}>(
      '/api/personal/claims/file/' + file.hash + '?archive=' + archive + '&index=' + i / blockSize,
      signal,
    );
    const part = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
    if (r.size !== bytes.length || part.length !== Math.min(blockSize, bytes.length - i))
      throw Error('票据传输不完整。');
    bytes.set(part, i);
  }
  if (hex(await crypto.subtle.digest('SHA-256', bytes)) !== file.hash) throw Error('票据校验失败，请重试。');
  check();
  return bytes;
}
export async function claimZip(data: ClaimsPage, read: (file: FileMeta) => Promise<Uint8Array>) {
  if (!data.selected) throw Error('请先选择报销夹。');
  const files: Record<string, Uint8Array> = {},
    paths = new Map<string, string>();
  const expenseRows: (string | number)[][] = [
    ['日期', '平台', '订单号', '费用', '商户', '币种', '实付', '退款', '净额', '发票号或文件', '核对状态'],
  ];
  const missing: (string | number)[][] = [['类型', '记录', '说明']],
    invoiceRows: (string | number)[][] = [
      ['票号', '开票方', '日期', '币种', '票面金额', '关联订单', '原件路径', '重复标记'],
    ];
  for (const o of data.expenses) {
    const linked = data.invoices.filter((i) => i.orders.includes(o.id)),
      amount = (n: number | null) => (n === null ? '' : moneyInput(n, o.currency));
    expenseRows.push([
      o.day,
      o.platform,
      o.reference,
      o.title,
      o.merchant,
      o.currency,
      amount(o.paid),
      amount(o.confirmedRefund),
      amount(o.net),
      linked.map((i) => i.number || i.file?.name).join(' / '),
      o.review ? '待核对' : '',
    ]);
    if (!linked.some((i) => i.file)) missing.push(['费用', o.reference, '缺少已关联的原始票据']);
  }
  for (const i of data.invoices) {
    let path = '';
    if (i.file) {
      path = paths.get(i.file.hash) ?? '';
      if (!path) {
        path = '原始票据/' + String(paths.size + 1).padStart(3, '0') + '-' + filename(i.file.name);
        files[path] = await read(i.file);
        paths.set(i.file.hash, path);
      }
    } else missing.push(['票据', i.number, '缺少原件']);
    invoiceRows.push([
      i.number,
      i.issuer,
      i.day,
      i.currency,
      i.amount === null ? '' : moneyInput(i.amount, i.currency),
      data.expenses
        .filter((o) => i.orders.includes(o.id))
        .map((o) => o.platform + ' ' + o.reference)
        .join(' / '),
      path,
      i.duplicate ? '疑似重复' : '',
    ]);
  }
  const trip = data.trips.find((t) => t.id === data.selected!.tripId);
  files['报销夹.csv'] = strToU8(
    csv([
      ['名称', '阶段', '关联行程', '行程日期', '备注'],
      [data.selected.title, data.selected.stage, trip?.title ?? '', trip?.start ?? '', data.selected.note],
    ]),
  );
  for (const [name, rows] of [
    ['费用明细.csv', expenseRows],
    ['票据清单.csv', invoiceRows],
    ['缺失材料.csv', missing],
  ] as const)
    files[name] = strToU8(csv(rows));
  return zipSync(files, {level: 0});
}
const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]!);
export function yearHtml(
  year: string,
  events: YearEvent[],
  sources: boolean,
  amounts: boolean,
  captions: YearCaption[] = [],
) {
  const sorted = [...events].sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
  const content = sorted
    .map((e) => {
      const details =
        e.kind === '消费' && !amounts
          ? e.detail
              .split(' · ')
              .filter((s) => !s.startsWith('订单净额 ') && s !== '金额待核对')
              .join(' · ')
          : e.detail;
      const link =
        sources && /^https?:\/\//i.test(e.url)
          ? '<a href="' + escape(e.url) + '" rel="noreferrer noopener">原始网页</a>'
          : '';
      const note = captions.find((c) => c.id === e.id && (e.kind !== '消费' || amounts));
      const caption = note
        ? '<blockquote>' + escape(note.text) + '<br>原文「' + escape(note.evidence) + '」</blockquote>'
        : '';
      return (
        '<article><time>' +
        escape(e.day) +
        '</time><span>' +
        escape(e.kind) +
        '</span><h2>' +
        escape(e.title) +
        '</h2><p>' +
        escape(details) +
        '</p>' +
        caption +
        link +
        '</article>'
      );
    })
    .join('');
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    escape(year) +
    ' · 个人年鉴</title><style>body{max-width:680px;margin:5vh auto;padding:20px;font:16px/1.65 system-ui;color:#243b34;background:#fafaf6}header{border-bottom:3px solid #32574d}article{padding:22px 0;border-bottom:1px solid #cdcec2;break-inside:avoid}h1{font-size:2.4em}h2{margin:4px 0}p{margin:5px 0}time,span{font-size:.84em}span{margin-left:1em;color:#53675d}a{color:#285b4b}</style><header><h1>' +
    escape(year) +
    ' 个人年鉴</h1><p>精选 ' +
    events.length +
    ' 条记录</p></header>' +
    content +
    '</html>'
  );
}
