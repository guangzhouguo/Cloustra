import {z} from 'zod';
import {tripDate} from '../itinerary.js';

export const personalNames = {
  ledger: '消费账本',
  reminders: '到期与价格提醒',
  claims: '报销夹',
  yearbook: '个人年鉴',
} as const;
export type PersonalArea = keyof typeof personalNames;
export function isPersonalArea(v: unknown): v is PersonalArea {
  return typeof v === 'string' && Object.hasOwn(personalNames, v);
}
export const currencies = ['CNY', 'USD', 'HKD', 'JPY', 'EUR', 'GBP', 'TWD', 'KRW', 'SGD', 'AUD', 'CAD'] as const;
export type Currency = (typeof currencies)[number];
export const currencySchema = z.enum(currencies);
export const categories = ['购物', '餐饮外卖', '交通', '住宿旅行', '订阅会员', '文娱学习', '健康运动', '其他'] as const;
export const platforms = [
  '京东',
  '淘宝',
  '支付宝',
  '微信支付',
  '携程',
  '美团',
  '饿了么',
  '滴滴',
  'Amazon',
  '拼多多',
  '其他',
  '手记',
] as const;
export const daySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(tripDate, '日期无效');
export const refSchema = z.string().trim().min(1).max(128);
const text = (n: number) => z.string().trim().max(n);
export const minor = z.number().int().min(0).max(9_999_999_999);
export const hashId = z.string().regex(/^[a-f0-9]{64}$/);
export const uuid = z.string().uuid();
export const webUrl = z
  .string()
  .max(1600)
  .refine((v) => {
    if (!v) return true;
    try {
      const u = new URL(v);
      return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password;
    } catch {
      return false;
    }
  }, '请填写有效的网页链接');
export function decimals(c: Currency) {
  return c === 'JPY' || c === 'KRW' ? 0 : 2;
}
export function parseMoney(raw: string, c: Currency): number | null {
  const input = raw.trim();
  const prefix = /^(人民币|CNY|RMB|HKD|USD|EUR|JPY|GBP|TWD|KRW|SGD|AUD|CAD|[¥￥$€£])\s*/i.exec(input);
  const accepted: Record<string, string[]> = {
    人民币: ['CNY'],
    RMB: ['CNY'],
    '¥': ['CNY', 'JPY'],
    '￥': ['CNY', 'JPY'],
    $: ['USD', 'HKD', 'TWD', 'SGD', 'AUD', 'CAD'],
    '€': ['EUR'],
    '£': ['GBP'],
  };
  if (prefix && !(accepted[prefix[1].toUpperCase()] ?? [prefix[1].toUpperCase()]).includes(c)) return null;
  let value = input.slice(prefix?.[0].length ?? 0).replace(/\s*元$/, '');
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(value)) value = value.replace(/,/g, '');
  if (!/^\d{1,11}(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.'),
    scale = decimals(c);
  if (fraction.slice(scale).replace(/0/g, '')) return null;
  const n = Number(whole) * 10 ** scale + Number(fraction.slice(0, scale).padEnd(scale, '0'));
  return minor.safeParse(n).success ? n : null;
}
export const formatMoney = (n: number, c: Currency) =>
  new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: c,
    currencyDisplay: 'code',
    minimumFractionDigits: decimals(c),
    maximumFractionDigits: decimals(c),
  }).format(n / 10 ** decimals(c));
export const moneyInput = (n: number, c: Currency) => (n / 10 ** decimals(c)).toFixed(decimals(c));
export function localDay(d = new Date()) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
export function guessCategory(title: string) {
  const rules: [(typeof categories)[number], RegExp][] = [
    ['订阅会员', /订阅|续费|会员|月费/],
    ['交通', /打车|车费|火车|地铁|出租|机票/],
    ['住宿旅行', /酒店|住宿|民宿|度假/],
    ['餐饮外卖', /外卖|餐饮|咖啡|午餐|晚餐/],
    ['文娱学习', /电影|课程|教材|音乐/],
    ['健康运动', /健身|跑步|医疗/],
  ];
  return rules.find(([, re]) => re.test(title))?.[0] ?? '其他';
}
export const orderInput = z
  .object({
    platform: text(40).min(1),
    reference: refSchema,
    day: daySchema,
    title: text(320).min(1),
    merchant: text(140),
    currency: currencySchema,
    paid: minor.nullable(),
    refunded: minor.nullable(),
    category: z.enum(categories),
    status: text(80),
    url: webUrl,
    evidence: text(900),
  })
  .strict();
export const refundInput = z
  .object({
    platform: text(40).min(1),
    reference: refSchema,
    refundId: refSchema,
    day: daySchema,
    currency: currencySchema,
    amount: minor.positive(),
    evidence: text(400),
  })
  .strict();
export type OrderInput = z.infer<typeof orderInput>;
export type Refund = z.infer<typeof refundInput>;
export interface Expense extends OrderInput {
  manual?: boolean;
  id: string;
  modified: string;
  note: string;
  categoryEdited: boolean;
  refunds: Refund[];
  confirmedRefund: number | null;
  net: number | null;
  review: boolean;
  duplicateOf?: string;
}
export interface MoneyTotal {
  currency: Currency;
  paid: number;
  refund: number;
  net: number;
  count: number;
  unknown: number;
}
export interface RepeatExpense {
  merchant: string;
  currency: Currency;
  amount: number;
  months: string[];
  ids: string[];
}
export const ledgerChange = z.discriminatedUnion('kind', [
  z
    .object({kind: z.literal('manual'), id: z.union([hashId, z.literal('')]), revision: text(60), item: orderInput})
    .strict(),
  z.object({kind: z.literal('remove-manual'), id: hashId, revision: text(60)}).strict(),
  z.object({kind: z.literal('orders'), items: z.array(orderInput).min(1).max(100)}).strict(),
  z.object({kind: z.literal('refunds'), items: z.array(refundInput).min(1).max(120)}).strict(),
  z.object({kind: z.literal('link-refund'), refund: refundInput, order: hashId}).strict(),
  z
    .object({kind: z.literal('duplicate'), id: hashId, primary: z.union([hashId, z.literal('')]), revision: text(60)})
    .strict(),
  z
    .object({
      kind: z.literal('classify'),
      id: hashId,
      revision: text(60),
      category: z.enum(categories),
      note: text(600),
    })
    .strict(),
]);
export const productSites = ['jd', 'taobao', 'tmall'] as const;
export function officialProduct(raw: string) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.port || u.username || u.password) return;
    if (u.hostname === 'item.jd.com') {
      const id = /^\/(\d{5,22})\.html$/.exec(u.pathname)?.[1];
      if (id) return {site: 'jd', sku: id, url: 'https://item.jd.com/' + id + '.html'} as const;
    }
    if (['item.taobao.com', 'detail.tmall.com'].includes(u.hostname) && u.pathname === '/item.htm') {
      const id = u.searchParams.get('id') ?? '',
        sku = u.searchParams.get('skuId') ?? '';
      if (/^\d{5,22}$/.test(id) && (!sku || /^\d{4,24}$/.test(sku)))
        return {
          site: u.hostname === 'item.taobao.com' ? 'taobao' : 'tmall',
          sku: sku || id,
          url: 'https://' + u.hostname + '/item.htm?id=' + id + (sku ? '&skuId=' + sku : ''),
        } as const;
    }
  } catch {}
}
export const quoteInput = z
  .object({
    price: minor.nullable(),
    shipping: minor.nullable(),
    currency: currencySchema,
    stock: z.enum(['有货', '无货', '未知']),
    condition: text(250),
    evidence: text(650).min(1),
    sku: text(100).min(1),
  })
  .strict();
export type QuoteInput = z.infer<typeof quoteInput>;
export interface Quote extends QuoteInput {
  id: string;
  date: string;
  source: '手记' | '网页';
  watchId: string;
}
const watchBase = {id: uuid, title: text(180).min(1), url: webUrl, note: text(500)};
export const watchInput = z.discriminatedUnion('type', [
  z
    .object({
      ...watchBase,
      type: z.literal('到期'),
      due: daySchema,
      days: z.number().int().min(0).max(365),
      category: z.enum(['会员续费', '积分里程', '材料有效期', '其他']),
    })
    .strict(),
  z
    .object({
      ...watchBase,
      type: z.literal('商品'),
      comparison: text(100).optional(),
      sku: text(100).min(1),
      currency: currencySchema,
      target: minor.nullable(),
      restock: z.boolean(),
      automatic: z.boolean(),
      interval: z.enum(['30', '60', '360', '1440']),
    })
    .strict(),
]);
export type WatchInput = z.infer<typeof watchInput>;
export type Watch = WatchInput & {
  modified: string;
  paused: boolean;
  checkedAt: string;
  nextAt: string;
  issue: string;
  latest?: Quote;
  priceMatch: boolean;
  stockMatch: boolean;
};
export interface Alert {
  id: string;
  watchId: string;
  title: string;
  detail: string;
  date: string;
  read: boolean;
}
export const reminderChange = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('watch'), watch: watchInput, revision: text(60)}).strict(),
  z.object({kind: z.literal('pause'), id: uuid, paused: z.boolean(), revision: text(60)}).strict(),
  z.object({kind: z.literal('remove'), id: uuid, revision: text(60)}).strict(),
  z.object({kind: z.literal('quote'), id: uuid, quote: quoteInput, revision: text(60)}).strict(),
  z.object({kind: z.literal('read'), id: hashId}).strict(),
]);
export const claimStages = ['整理中', '待提交', '已提交', '已报销'] as const;
export const claimInput = z
  .object({
    id: uuid,
    title: text(160).min(1),
    tripId: z.union([z.literal(''), uuid]),
    stage: z.enum(claimStages),
    note: text(800),
    orders: z.array(hashId).max(600),
  })
  .strict();
export type ClaimInput = z.infer<typeof claimInput>;
export const fileKinds = ['application/pdf', 'image/png', 'image/jpeg', 'application/ofd'] as const;
export const attachmentMeta = z
  .object({
    name: text(165).min(1),
    hash: hashId,
    size: z
      .number()
      .int()
      .min(1)
      .max(12 * 1024 * 1024),
    mime: z.enum(fileKinds),
  })
  .strict();
export type FileMeta = z.infer<typeof attachmentMeta>;
export const invoiceInput = z
  .object({
    id: uuid,
    claimId: uuid,
    number: text(100),
    issuer: text(180),
    day: z.union([z.literal(''), daySchema]),
    currency: currencySchema,
    amount: minor.nullable(),
    orders: z.array(hashId).max(600),
    note: text(500),
    file: attachmentMeta.nullable(),
  })
  .strict();
export type InvoiceInput = z.infer<typeof invoiceInput>;
export type Claim = ClaimInput & {modified: string};
export type Invoice = InvoiceInput & {modified: string; duplicate: boolean};
export const claimChange = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('claim'), value: claimInput, revision: text(60)}).strict(),
  z.object({kind: z.literal('invoice'), value: invoiceInput, revision: text(60)}).strict(),
  z.object({kind: z.literal('remove-invoice'), id: uuid, revision: text(60)}).strict(),
  z.object({kind: z.literal('remove-claim'), id: uuid, revision: text(60)}).strict(),
]);
export const mediaInput = z
  .object({
    kind: z.enum(['音乐', '观影', '阅读']),
    source: text(80).min(1),
    reference: refSchema,
    day: daySchema,
    time: text(36),
    title: text(320).min(1),
    creator: text(180),
    duration: z.number().int().min(0).max(604800000).nullable(),
    url: webUrl,
  })
  .strict();
export type MediaInput = z.infer<typeof mediaInput>;
export const yearCaption = z
  .object({id: text(100).min(1), text: text(180).min(1), evidence: text(200).min(1)})
  .strict();
export type YearCaption = z.infer<typeof yearCaption>;
export const yearChange = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('media'), items: z.array(mediaInput).min(1).max(120)}).strict(),
  z
    .object({
      kind: z.literal('selection'),
      year: z.string().regex(/^\d{4}$/),
      ids: z.array(text(100).min(1)).max(120),
      captions: z.array(yearCaption).max(120),
      revision: text(60),
    })
    .strict(),
]);
export interface YearEvent {
  id: string;
  day: string;
  kind: '行程' | '收藏' | '消费' | MediaInput['kind'];
  title: string;
  detail: string;
  url: string;
  proof?: string[];
  duration?: number | null;
}
export const eventKinds = ['行程', '收藏', '消费', '音乐', '观影', '阅读'] as const;
export const querySchema = z
  .object({
    q: text(160).optional(),
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
    year: z
      .string()
      .regex(/^\d{4}$/)
      .optional(),
    category: text(32).optional(),
    platform: text(32).optional(),
    state: text(32).optional(),
    sort: z.enum(['new', 'old', 'amount']).optional(),
    historyOffset: z
      .string()
      .regex(/^\d{1,8}$/)
      .optional(),
    offset: z
      .string()
      .regex(/^\d{1,8}$/)
      .optional(),
    id: text(128).optional(),
  })
  .strict();
export type PersonalQuery = z.infer<typeof querySchema>;
export const requestMeta = {archive: hashId, requestId: uuid};
export interface PersonalMeta {
  archive: string;
  mode: 'local' | 'account' | 'device';
  canUseHost: boolean;
  accountLogin?: string;
}
export interface ChangeResult {
  added: number;
  updated: number;
  unchanged: number;
}
export interface LedgerPage extends PersonalMeta {
  items: Expense[];
  matches: number;
  months: string[];
  platforms: string[];
  totals: MoneyTotal[];
  recurring: RepeatExpense[];
  possibleDuplicates: {id: string; primary: string; title: string; other: string}[];
  unmatched: Refund[];
}
export interface RemindersPage extends PersonalMeta {
  items: Watch[];
  alerts: Alert[];
  quotes: Quote[];
  quoteCount: number;
  alertCount: number;
  unread: number;
  today: string;
}
export interface ClaimSummary extends Claim {
  invoices: number;
  missing: number;
  duplicates: number;
  totals: MoneyTotal[];
}
export interface ClaimsPage extends PersonalMeta {
  items: ClaimSummary[];
  selected?: ClaimSummary;
  expenses: Expense[];
  invoices: Invoice[];
  trips: {id: string; title: string; start: string}[];
}
export interface YearMonth {
  month: string;
  counts: Partial<Record<YearEvent['kind'], number>>;
  listeningMs: number;
}
export interface YearPage extends PersonalMeta {
  year: string;
  years: string[];
  months: YearMonth[];
  items: YearEvent[];
  matches: number;
  undated: number;
  selection: {items: YearEvent[]; captions: YearCaption[]; modified: string};
}
export type PersonalPages = {ledger: LedgerPage; reminders: RemindersPage; claims: ClaimsPage; yearbook: YearPage};
export type PersonalChange =
  | z.infer<typeof ledgerChange>
  | z.infer<typeof reminderChange>
  | z.infer<typeof claimChange>
  | z.infer<typeof yearChange>;
