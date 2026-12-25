import type {ChromeNode, ChromeSnapshot} from '../chrome-browser.js';
import {guessCategory, officialProduct, parseMoney, type OrderInput, type QuoteInput} from './domain.js';
export const orderHomes = {
  京东: 'https://order.jd.com/center/list.action',
  淘宝: 'https://buyertrade.taobao.com/trade/itemlist/list_bought_items.htm',
} as const;
export type OrderSite = keyof typeof orderHomes;
export function orderSite(value: string): OrderSite | undefined {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return;
    if (
      (u.hostname === 'order.jd.com' && /^\/(?:center\/(?:list|order)\.action|order\/)/.test(u.pathname)) ||
      (u.hostname === 'details.jd.com' && u.pathname.startsWith('/normal/'))
    )
      return '京东';
    if (
      ['buyertrade.taobao.com', 'trade.taobao.com', 'buyertrade2.taobao.com'].includes(u.hostname) &&
      /^\/(?:trade\/(?:itemlist|detail)|tradeDetail)/.test(u.pathname)
    )
      return '淘宝';
  } catch {}
}
function hidden(n: ChromeNode) {
  return (
    n.attrs?.hidden !== undefined ||
    n.attrs?.['aria-hidden'] === 'true' ||
    n.style?.display === 'none' ||
    n.style?.visibility === 'hidden'
  );
}
const mark = (n: ChromeNode) =>
  [n.attrs?.id, n.attrs?.class, n.attrs?.['data-e2e'], n.attrs?.['data-testid']].filter(Boolean).join(' ');
export function visible(root: ChromeNode[], omitPromotions = false): ChromeNode[] {
  const found: ChromeNode[] = [],
    stack = root.slice().reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (hidden(n) || (omitPromotions && /recommend|guess-like|猜你喜欢|related-list|similar-list/i.test(mark(n))))
      continue;
    found.push(n);
    if (n.children) for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
  return found;
}
export const nodeText = (n: ChromeNode) =>
  visible([n], true)
    .flatMap((k) => (k.text?.trim() ? [k.text.trim()] : []))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
export function siteBlock(doc: ChromeSnapshot) {
  const u = new URL(doc.url);
  if (
    /^(?:passport|login|verify)\./.test(u.hostname) ||
    /安全验证|访问验证|验证码中间页|请完成安全验证/.test(doc.title)
  )
    return '网站要求本人登录或完成验证。';
  const lines = visible(doc.nodes, true).flatMap((n) => (n.text?.trim() ? [n.text.trim()] : []));
  return lines.some((s) =>
    /^(请先登录|请登录后查看订单|登录后查看订单|请完成下方验证|拖动滑块完成验证)[！。]?$/.test(s),
  )
    ? '网站要求本人登录或完成验证。'
    : '';
}
function captureNumber(text: string, labels: string) {
  const re = new RegExp(
    '(?:' + labels + ')\\s*[:：]?\\s*(?:人民币|[¥￥])?\\s*([\\d,]+(?:\\.\\d{1,2})?)(?![\\d.])',
    'g',
  );
  const found = new Map<number, string>();
  for (const match of text.matchAll(re)) {
    if (/^\s*(?:元\s*)?(?:起|[-~～至]\s*[¥￥]?\s*\d)/.test(text.slice(match.index + match[0].length))) return;
    const amount = parseMoney(match[1], 'CNY');
    if (amount !== null) found.set(amount, match[0]);
  }
  if (found.size === 1) {
    const [amount, quote] = found.entries().next().value!;
    return {amount, quote};
  }
}
const orderNo = /(?:订单编号|订单号码|订单号)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9-]{5,49})/;
function orderCard(n: ChromeNode, site: OrderSite, page: string): OrderInput | undefined {
  const all = visible([n], true),
    text = nodeText(n),
    attrs = n.attrs ?? {},
    reference =
      orderNo.exec(text)?.[1] ??
      attrs['data-orderid'] ??
      attrs['data-order-id'] ??
      /^tb-([0-9]+)$/.exec(attrs.id ?? '')?.[1];
  if (!reference) return;
  const day = /(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)/.exec(text);
  const named = all.filter((k) =>
    /p-name|goods-name|product-name|item-title|productTitle|goodsTitle|order-title/i.test(mark(k)),
  );
  const productLink = all.find((k) => k.tag === 'a' && k.attrs?.title && !/订单|详情|店铺/.test(k.attrs.title));
  const title =
    named.map(nodeText).filter(Boolean).join('、') ||
    productLink?.attrs?.title ||
    all.find((k) => k.tag === 'img' && k.attrs?.alt?.length)?.attrs?.alt;
  if (!day || !title) return;
  const paid = captureNumber(text, '实付款(?:[（(]元[）)])?|实付金额|实际支付|实付|已支付金额|订单实付');
  const refund = captureNumber(text, '已退款金额|已退款|退款总额|累计退款|退款成功金额');
  const status =
    (all.find((k) => /order-status|trade-status|orderStatus/.test(mark(k)))
      ? nodeText(all.find((k) => /order-status|trade-status|orderStatus/.test(mark(k)))!)
      : '') ||
    /部分退款|退款成功|交易成功|已完成|等待付款|待付款|已取消|交易关闭|已付款|待收货/.exec(text)?.[0] ||
    '';
  const merchant = all.find((k) => /shop-name|shopName|seller-name|shop-txt/i.test(mark(k)));
  let url = page;
  const detail = all.find(
    (k) => k.tag === 'a' && /订单详情|查看订单/.test(nodeText(k)) && k.attrs?.href && k.attrs.href !== '#',
  );
  if (detail) {
    try {
      const link = new URL(detail.attrs!.href, page);
      if (orderSite(link.href) === site && link.href.includes(reference)) url = link.href;
    } catch {}
  }
  if (site === '京东' && /^\d+$/.test(reference) && new URL(url).hostname === 'order.jd.com')
    url = 'https://details.jd.com/normal/item.action?orderid=' + reference;
  return {
    platform: site,
    reference,
    day: [day[1], day[2].padStart(2, '0'), day[3].padStart(2, '0')].join('-'),
    title: title.slice(0, 320),
    merchant: merchant ? nodeText(merchant).slice(0, 140) : '',
    currency: 'CNY',
    paid: paid?.amount ?? null,
    refunded: refund?.amount ?? null,
    category: guessCategory(title),
    status: status.slice(0, 80),
    url,
    evidence: [reference, day[0], paid?.quote, refund?.quote, status].filter(Boolean).join(' · '),
  };
}
export function parseOrders(doc: ChromeSnapshot) {
  const site = orderSite(doc.url),
    blocked = siteBlock(doc);
  const items: OrderInput[] = [];
  let skipped = 0;
  const result = {items, skipped, blocked, end: false, next: undefined as number | undefined, empty: false};
  if (blocked || !site) return result;
  const all = visible(doc.nodes, true),
    cards = all.filter(
      (n) =>
        n.tag !== 'a' &&
        (n.attrs?.['data-order-id'] ||
          n.attrs?.['data-orderid'] ||
          /^tb-\d+$/.test(n.attrs?.id ?? '') ||
          (n.tag === 'tbody' && orderNo.test(nodeText(n))) ||
          /(?:^|\s)(?:order-(?:card|item|container)|bought-wrapper)(?:[-_\s]|$)/i.test(mark(n))),
    );
  const roots = cards.filter((n) => !visible(n.children ?? [], true).some((child) => cards.includes(child))),
    seen = new Set<string>();
  for (const card of roots) {
    const row = orderCard(card, site, doc.url);
    if (!row) {
      skipped++;
      continue;
    }
    if (!seen.has(row.reference)) {
      items.push(row);
      seen.add(row.reference);
    }
  }
  if (!roots.length && /detail|\/normal\//i.test(new URL(doc.url).pathname) && doc.nodes[0]) {
    const row = orderCard(doc.nodes[0], site, doc.url);
    if (row) items.push(row);
  }
  const next = all.find(
    (n) =>
      ['a', 'button'].includes(n.tag ?? '') &&
      /^(?:下一页|下页|下一页[>›»])$/.test(n.attrs?.['aria-label'] || nodeText(n)),
  );
  const disabled =
    next &&
    (next.attrs?.disabled !== undefined ||
      next.attrs?.['aria-disabled'] === 'true' ||
      /disabled|disable|pn-disabled/.test(mark(next)));
  result.next = next && !disabled ? next.id : undefined;
  result.skipped = skipped;
  const lines = all.flatMap((n) => (n.text?.trim() ? [n.text.trim()] : []));
  result.empty =
    !items.length && !skipped && lines.some((s) => /^(暂无订单|没有符合条件的订单|您还没有相关订单)[。！]?$/.test(s));
  result.end = !!disabled || lines.some((s) => /^(没有更多订单了|已显示全部订单|没有更多了)[。！]?$/.test(s));
  return result;
}
export function readProduct(doc: ChromeSnapshot, expected: string, sku: string): QuoteInput {
  const block = siteBlock(doc);
  if (block) throw Error(block);
  const actual = officialProduct(doc.url),
    want = officialProduct(expected);
  if (!actual || !want || actual.url !== want.url || actual.sku !== sku) throw Error('当前页没有匹配到指定商品规格。');
  if (actual.site !== 'jd' && !new URL(expected).searchParams.has('skuId'))
    throw Error('请在原页选择规格，并保存含 skuId 的链接。');
  const all = visible(doc.nodes, true),
    areas = all.filter((n) =>
      /summary-price|price-area|priceArea|product-(?:info|price)|itemInfo|trade-price|sku-name|summary-stock|freight|delivery-fee|sku-price|stock-state/i.test(
        mark(n),
      ),
    );
  const fragments = areas.map(nodeText).filter(Boolean);
  const text = fragments.length
    ? fragments.join(' ')
    : all
        .filter((n) => n.tag === 'main')
        .map(nodeText)
        .join(' ');
  const labelled = captureNumber(text, '到手价|商品售价|当前售价|现价|京东价|销售价|售价');
  const explicit = all
    .filter((n) => new RegExp('(?:^|\\s)J-p-' + sku + '(?:\\s|$)').test(mark(n)))
    .map((n) => parseMoney(nodeText(n), 'CNY'))
    .filter((n): n is number => n !== null);
  const price = labelled?.amount ?? (new Set(explicit).size === 1 ? explicit[0] : null);
  const fee = captureNumber(text, '运费|配送费');
  const free =
    /(?:包邮|免运费|免邮)(?!门槛)/.test(text) && !/(?:满.{0,18}|不|非|仅.{0,16})(?:免邮|包邮|免运费)/.test(text);
  const shipping = fee?.amount ?? (free ? 0 : null);
  const condition =
    /(?:券后|需领券|用券|会员(?:专享|价)|PLUS(?:专享|价)|预售|定金|尾款|以旧换新|限新客|补贴资格|满.{0,16}(?:减|免运费|包邮|免邮))[^。；|]{0,65}/i.exec(
      text,
    )?.[0] ?? '';
  const stock = /无货|缺货|售罄|暂不支持配送/.test(text) ? '无货' : /现货|有货/.test(text) ? '有货' : '未知';
  if (price === null && stock === '未知') throw Error('原页没有显示可核对的价格或库存。');
  return {
    sku,
    price,
    shipping,
    currency: 'CNY',
    condition,
    stock,
    evidence: [
      labelled?.quote ?? (price !== null ? '商品价格 ' + explicit[0] : ''),
      fee?.quote ?? (shipping === 0 ? '免运费' : ''),
      condition,
      stock === '未知' ? '' : stock,
    ]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 650),
  };
}
