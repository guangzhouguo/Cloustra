import {uiText} from '../language';
import {apiGet, apiPost, captureAccessCheck} from '../api';
import {readTabDocument} from '../chrome-browser/read-document';
import type {ChromeTabView, ChromeReceipt} from '../../shared/chrome-browser';
import {parseOrders, orderHomes, orderSite, type OrderSite} from '../../shared/personal/web-source';
import type {OrderInput} from '../../shared/personal/domain';
const base = '/api/browser/chrome/';
const owns = (t: ChromeTabView) => !!t.leaseId && (!t.interaction || t.interaction.isController);
function wait(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, 500);
    signal.addEventListener('abort', stop, {once: true});
  });
}
export async function scanOrders(
  site: OrderSite,
  signal: AbortSignal,
  progress: (rows: OrderInput[], pages: number, skipped: number) => void,
) {
  const check = captureAccessCheck(signal),
    status = async () => {
      check();
      const s = await apiGet<{tabs: ChromeTabView[]}>(base + 'status', signal);
      check();
      return s.tabs;
    };
  const candidates = (await status()).filter(
    (t) => owns(t) && orderSite(t.url) === site && /list/i.test(new URL(t.url).pathname),
  );
  const last = candidates.at(-1),
    start = new URL(last?.url ?? orderHomes[site]);
  for (const key of ['page', 'pageNum', 'pageNo', 'pageIndex'])
    if (Number(start.searchParams.get(key) ?? 0) > 1) start.searchParams.set(key, '1');
  const tab =
    (last?.url === start.href ? last : undefined) ??
    (await apiPost<ChromeTabView>(
      base + 'tabs/open',
      {url: start.href, requestId: crypto.randomUUID()},
      30000,
      signal,
    ));
  const rows = new Map<string, OrderInput>(),
    signatures = new Set<string>();
  let previous = '',
    pages = 0,
    skipped = 0,
    seq = 0,
    deadline = Date.now() + 18000;
  while (Date.now() < deadline) {
    const view = (await status()).find((t) => t.tabId === tab.tabId);
    if (!view || view.leaseId !== tab.leaseId || !owns(view)) throw Error('订单标签已关闭或已切换控制设备。');
    if (view.loading || view.url === 'about:blank') {
      await wait(signal);
      continue;
    }
    if (orderSite(view.url) !== site) throw Error('请点「打开订单网页」，在云舱中完成登录或网页验证后重新读取。');
    const doc = await readTabDocument(view, false, apiPost, signal, check),
      page = parseOrders(doc);
    if (doc.url !== view.url || orderSite(doc.url) !== site) throw Error('订单页面已切换。');
    if (page.blocked) throw Error(page.blocked);
    if (page.empty) return pages ? '已读完当前网页范围。' : '网站显示这个范围内没有订单。';
    const signature = JSON.stringify(page.items.map((i) => i.reference));
    if ((!page.items.length && !page.skipped) || signature === previous) {
      await wait(signal);
      continue;
    }
    if (signatures.has(signature)) return uiText('网页返回了已读取的订单页，已保留前 {0} 页。',pages);
    previous = signature;
    signatures.add(signature);
    pages++;
    skipped += page.skipped;
    page.items.forEach((o) => rows.set(o.reference, o));
    progress([...rows.values()], pages, skipped);
    if (page.next === undefined)
      return page.end
        ? uiText('从起始页读到网页列表末尾，共 {0} 页。',pages)
        : uiText('已读取 {0} 页。网站没有提供可识别的下一页。',pages);
    if (pages >= 60) return '本次已读取 60 页，可在原网页更改日期范围后再同步。';
    const fresh = (await status()).find((t) => t.tabId === tab.tabId);
    if (
      !fresh ||
      !owns(fresh) ||
      fresh.leaseId !== tab.leaseId ||
      fresh.documentId !== view.documentId ||
      fresh.url !== view.url
    )
      throw Error('原网页发生变化，请核对已有预览。');
    seq = Math.max(seq, fresh.view?.lastSeq ?? 0) + 1;
    const receipt = await apiPost<ChromeReceipt>(
      base + 'command',
      {
        tabId: fresh.tabId,
        leaseId: fresh.leaseId,
        documentId: fresh.documentId,
        ...(fresh.view && {viewId: fresh.view.viewId}),
        seq,
        requestId: crypto.randomUUID(),
        action: {kind: 'click', nodeId: page.next},
      },
      20000,
      signal,
    );
    if (receipt.phase !== 'dispatched') throw Error('下一页尚未确认，已读取的订单保留在预览中。');
    deadline = Date.now() + 18000;
    await wait(signal);
  }
  throw Error('网页尚未显示可识别的新订单。可以打开原页检查日期筛选，或使用平台导出的账单。');
}
