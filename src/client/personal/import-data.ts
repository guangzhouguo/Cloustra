import {strFromU8, unzipSync} from 'fflate';
import {
  currencies,
  daySchema,
  guessCategory,
  mediaInput,
  refundInput,
  orderInput,
  parseMoney,
  type Currency,
  type MediaInput,
  type OrderInput,
  type Refund,
} from '../../shared/personal/domain';
export interface BillImport {
  orders: OrderInput[];
  refunds: Refund[];
  skipped: number;
  issues: string[];
}
export function csvRows(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '');
  const candidates = ['\t', ',', ';'];
  const delimiter = candidates
    .map((d) => ({
      d,
      n: Math.max(
        0,
        ...text
          .slice(0, 16000)
          .split(/\r?\n/)
          .map((l) => l.split(d).length - 1),
      ),
    }))
    .sort((a, b) => b.n - a.n)[0].d;
  let cur = '',
    row: string[] = [],
    quoted = false;
  const out: string[][] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && ch === delimiter) {
      row.push(cur.trim());
      cur = '';
    } else if (!quoted && (ch === '\r' || ch === '\n')) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur.trim());
      if (row.some(Boolean)) out.push(row);
      row = [];
      cur = '';
    } else cur += ch;
  }
  if (quoted) throw Error('CSV 的引号没有闭合。');
  row.push(cur.trim());
  if (row.some(Boolean)) out.push(row);
  return out;
}
function xlsxRows(bytes: Uint8Array) {
  let expanded = 0;
  const files = unzipSync(bytes, {
    filter: ({name, originalSize}) => {
      if (!/^xl\/(?:sharedStrings\.xml|workbook\.xml|worksheets\/sheet\d+\.xml)$/.test(name)) return false;
      expanded += originalSize;
      if (expanded > 65 * 1024 * 1024) throw Error('工作簿过大，请按年份分开导入。');
      return true;
    },
  });
  const xml = (b: Uint8Array) => new DOMParser().parseFromString(strFromU8(b), 'application/xml');
  const els = (e: Document | Element, name: string) => Array.from(e.getElementsByTagNameNS('*', name));
  const strings = files['xl/sharedStrings.xml']
    ? els(xml(files['xl/sharedStrings.xml']), 'si').map((si) =>
        els(si, 't')
          .map((x) => x.textContent ?? '')
          .join(''),
      )
    : [];
  const date1904 =
    files['xl/workbook.xml'] &&
    ['1', 'true'].includes(els(xml(files['xl/workbook.xml']), 'workbookPr')[0]?.getAttribute('date1904') ?? '');
  const rows: string[][] = [];
  for (const [name, b] of Object.entries(files))
    if (name.includes('/worksheets/')) {
      const dateColumns = new Set<number>();
      for (const r of els(xml(b), 'row')) {
        const row: string[] = [];
        for (const c of els(r, 'c')) {
          const col = /^([A-Z]{1,3})\d+$/.exec(c.getAttribute('r') ?? '')?.[1];
          if (!col) continue;
          const index = [...col].reduce((s, l) => s * 26 + l.charCodeAt(0) - 64, 0) - 1;
          if (index >= 100) continue;
          const v = els(c, 'v')[0]?.textContent ?? '',
            type = c.getAttribute('t');
          row[index] =
            type === 's'
              ? (strings[Number(v)] ?? '')
              : type === 'inlineStr'
                ? els(c, 't')
                    .map((t) => t.textContent ?? '')
                    .join('')
                : v;
          if (/^(?:Date|日期|.*日期|交易时间|创建时间|支付时间|时间)$/.test(row[index])) dateColumns.add(index);
          else if (date1904 && dateColumns.has(index) && /^\d{4,5}(?:\.\d+)?$/.test(row[index]))
            row[index] = String(Number(row[index]) + 1462);
        }
        if (row.some(Boolean)) rows.push(Array.from(row, (s) => (s ?? '').trim()));
      }
    }
  return rows;
}
export async function readTable(file: File) {
  if (file.size > 24 * 1024 * 1024) throw Error('请选择 24 MB 以内的文件，可分批导入。');
  const b = new Uint8Array(await file.arrayBuffer());
  if (file.name.toLowerCase().endsWith('.xlsx')) return xlsxRows(b);
  let text;
  try {
    text = new TextDecoder('utf-8', {fatal: true}).decode(b);
  } catch {
    text = new TextDecoder('gb18030').decode(b);
  }
  return csvRows(text);
}
export function dateFrom(input: string, order: 'ymd' | 'mdy' | 'dmy' = 'ymd') {
  let m = /^((?:19|20)\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日|$|[ T])/.exec(input.trim()),
    year = m?.[1],
    month = m?.[2],
    day = m?.[3];
  if (!m && order !== 'ymd') {
    m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(input.trim());
    if (m) {
      year = m[3].length === 2 ? (Number(m[3]) >= 70 ? '19' : '20') + m[3] : m[3];
      month = order === 'mdy' ? m[1] : m[2];
      day = order === 'mdy' ? m[2] : m[1];
    }
  }
  if (!year && /^\d{5}(?:\.\d+)?$/.test(input)) {
    const n = Number(input);
    if (n >= 25569 && n < 73050)
      return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000).toISOString().slice(0, 10);
  }
  const v = [year, month?.padStart(2, '0'), day?.padStart(2, '0')].join('-');
  return daySchema.safeParse(v).success ? v : '';
}
function columns(row: string[]) {
  const map = new Map(
    row.map((v, i) => [
      v
        .replace(/[\s:：]/g, '')
        .replace(/（/g, '(')
        .replace(/）/g, ')'),
      i,
    ]),
  );
  return (r: string[], ...names: string[]) => {
    for (const n of names) {
      const i = map.get(n);
      if (i !== undefined && r[i]?.trim()) return r[i].trim();
    }
    return '';
  };
}
export function billRows(rows: string[][], fallback: OrderInput['platform']): BillImport {
  const result: BillImport = {orders: [], refunds: [], skipped: 0, issues: []};
  const header = rows.findIndex(
    (r) =>
      r.some((s) => ['订单号', '订单编号', '交易订单号', '交易单号', '商户单号', '退款单号'].includes(s.trim())) &&
      r.some((s) => /日期|时间/.test(s)),
  );
  if (header < 0) throw Error('未找到订单号和日期列。可用本应用的 CSV 模板，或支付宝、微信支付导出的账单。');
  let get = columns(rows[header]);
  const issue = (i: number, s: string) => {
    result.skipped++;
    if (result.issues.length < 8) result.issues.push('第 ' + (i + 1) + ' 行：' + s);
  };
  for (let i = header + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.some((v) => ['交易订单号', '交易单号', '订单号'].includes(v))) {
      get = columns(row);
      continue;
    }
    const ref = get(row, '订单号', '订单编号', '交易订单号', '交易单号', '商户单号'),
      day = dateFrom(get(row, '日期', '下单日期', '交易时间', '支付时间', '创建时间', '交易日期', '退款日期'));
    if (!ref && !day) {
      if (row.some((v) => /\d/.test(v)) && !/合计|合共|笔数|说明|仅供/.test(row.join(' ')))
        issue(i, '缺少可识别的订单号和日期');
      continue;
    }
    const src =
      get(row, '平台', '来源') ||
      (rows[header].includes('交易分类') ? '支付宝' : rows[header].includes('当前状态') ? '微信支付' : fallback);
    const platform = src.trim() || fallback;
    const code = (get(row, '币种', '货币') || 'CNY').toUpperCase().replace(/^人民币$/, 'CNY');
    if (!currencies.includes(code as Currency) || !day) {
      issue(i, '日期或币种不明确');
      continue;
    }
    const currency = code as Currency;
    const direction = get(row, '收/支', '收支', '收支类型'),
      status = get(row, '状态', '交易状态', '当前状态'),
      title = get(row, '标题', '商品名称', '商品说明', '商品', '订单标题', '交易类型'),
      merchant = get(row, '商户', '店铺', '交易对方', '商家名称');
    const separateRefund = get(row, '退款单号', '退款流水号'),
      original = get(row, '原订单号', '原交易单号', '原交易订单号', '原订单编号');
    const amount = get(row, '实付', '实付金额', '实付款', '金额(元)', '金额', '交易金额'),
      refundText = get(row, '累计退款', '已退款金额', '退款金额');
    if (separateRefund || (direction === '收入' && /退/.test([title, status, get(row, '交易分类')].join(' ')))) {
      const n = parseMoney(refundText || amount, currency),
        refundId = separateRefund || ref;
      if (!refundId || !n) {
        issue(i, '退款流水或金额不完整');
        continue;
      }
      const detail = refundInput.safeParse({
        platform,
        reference: original || (separateRefund ? ref : '') || '待关联-' + refundId,
        refundId,
        day,
        currency,
        amount: n,
        evidence: [status, refundText || amount].join(' ').trim(),
      });
      if (detail.success) result.refunds.push(detail.data);
      else issue(i, '退款字段不符合格式');
      continue;
    }
    if (direction && direction !== '支出' && direction !== '付款') {
      issue(i, '非支出记录');
      continue;
    }
    if (!ref || !title) {
      issue(i, '缺少订单号或标题');
      continue;
    }
    const paid = amount ? parseMoney(amount, currency) : null,
      refunded = refundText ? parseMoney(refundText, currency) : null;
    if ((amount && paid === null) || (refundText && refunded === null)) {
      issue(i, '金额格式无法核对');
      continue;
    }
    const category = get(row, '分类');
    const parsed = orderInput.safeParse({
      platform,
      reference: ref,
      day,
      title,
      merchant,
      currency,
      paid,
      refunded,
      category: category || guessCategory(title + ' ' + get(row, '交易分类')),
      status,
      url: get(row, '原链接', '来源链接'),
      evidence: [status, amount && '实付 ' + amount, refundText && '退款 ' + refundText].filter(Boolean).join(' · '),
    });
    if (parsed.success) result.orders.push(parsed.data);
    else issue(i, '字段不符合订单格式');
  }
  return result;
}
export async function mediaFile(
  file: File,
  source: 'Spotify' | 'Netflix' | '阅读或影音',
  dateOrder: 'ymd' | 'mdy' | 'dmy',
) {
  const items: MediaInput[] = [];
  let skipped = 0;
  if (file.size > 64 * 1024 * 1024) throw Error('单个历史文件上限 64 MB，请分文件导入。');
  if (source === 'Spotify') {
    const data: unknown = JSON.parse(await file.text());
    if (!Array.isArray(data)) throw Error('请选择 Spotify 导出的播放历史 JSON 数组。');
    for (const r of data) {
      const raw = r?.ts ?? r?.endTime,
        title = r?.master_metadata_track_name ?? r?.trackName ?? r?.episode_name,
        creator = r?.master_metadata_album_artist_name ?? r?.artistName ?? r?.episode_show_name ?? '';
      const day = typeof raw === 'string' ? dateFrom(raw) : '';
      if (!day || typeof title !== 'string' || !title) {
        skipped++;
        continue;
      }
      const ms = r.ms_played ?? r.msPlayed,
        uri = String(r.spotify_track_uri ?? r.spotify_episode_uri ?? ''),
        match = /^spotify:(track|episode):([a-zA-Z0-9]{22})$/.exec(uri);
      items.push({
        kind: '音乐',
        source,
        reference: await stable([raw, title, creator, uri]),
        day,
        time: String(raw).slice(0, 36),
        title: title.slice(0, 320),
        creator: String(creator).slice(0, 180),
        duration: Number.isSafeInteger(ms) && ms >= 0 && ms <= 604800000 ? ms : null,
        url: match ? 'https://open.spotify.com/' + match[1] + '/' + match[2] : '',
      });
    }
  } else {
    const rows = await readTable(file),
      h = rows.findIndex((r) => r.some((v) => ['Title', '标题', '片名', '书名', '名称', '节目名称'].includes(v)));
    if (h < 0) throw Error('缺少标题列。Netflix 原始导出通常包含 Title 和 Date。');
    const get = columns(rows[h]),
      occurrences = new Map<string, number>();
    for (const row of rows.slice(h + 1)) {
      const title = get(row, 'Title', '标题', '片名', '节目名称', '书名', '名称'),
        day = dateFrom(get(row, 'Date', '日期', '时间', '阅读日期', '观看日期'), dateOrder),
        creator = get(row, '作者', '创作者', '艺人'),
        value = get(row, '类型'),
        kind = source === 'Netflix' ? '观影' : value === '音乐' || value === '观影' ? value : '阅读',
        platform = source === 'Netflix' ? source : get(row, '来源', '平台') || '阅读记录';
      if (!day || !title) {
        skipped++;
        continue;
      }
      const key = JSON.stringify([platform, kind, day, title, creator]),
        nth = occurrences.get(key) ?? 0;
      occurrences.set(key, nth + 1);
      items.push({
        kind,
        source: platform.slice(0, 80),
        reference:
          get(row, '记录ID') ||
          (await stable(nth ? [platform, kind, day, title, creator, nth] : [platform, kind, day, title, creator])),
        day,
        time: '',
        title: title.slice(0, 320),
        creator: creator.slice(0, 180),
        duration: null,
        url: get(row, '原链接', '链接'),
      });
    }
  }
  const valid = items.flatMap((item) => {
    const r = mediaInput.safeParse(item);
    if (r.success) return [r.data];
    skipped++;
    return [];
  });
  return {items: valid, skipped};
}
export async function stable(fields: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  return hex(await crypto.subtle.digest('SHA-256', bytes));
}
export const hex = (data: ArrayBuffer) =>
  [...new Uint8Array(data)].map((n) => n.toString(16).padStart(2, '0')).join('');
