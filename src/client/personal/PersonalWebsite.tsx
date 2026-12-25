import {uiText} from '../language';
import {useEffect, useState, useSyncExternalStore} from 'react';
import {ChromeBrowser, type ChromeSession} from '../chrome-browser/ChromeBrowser';
import {orderHomes, orderSite, type OrderSite} from '../../shared/personal/web-source';
function SiteControls({session, site, ready}: {session: ChromeSession; site: OrderSite; ready: boolean}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [started, setStarted] = useState(false),
    [issue, setIssue] = useState('');
  useEffect(() => {
    if (started || !ready || state.busy || state.setupMessage || state.status !== 'ready') return;
    setStarted(true);
    const target = state.tabs.findLast(
      (t) =>
        !!t.leaseId &&
        (!t.interaction || t.interaction.isController) &&
        orderSite(t.url) === site &&
        /list/i.test(t.url),
    );
    (target ? session.selectTab(target.tabId) : session.open(orderHomes[site])).catch((e) => setIssue(String(e)));
  }, [started, ready, state, session, site]);
  return issue || state.error || state.setupMessage ? (
    <p role="alert">
      {issue || state.error || state.setupMessage}{' '}
      <button
        onClick={() => {
          setIssue('');
          setStarted(false);
          session.reconnect();
        }}
      >{uiText('重试')}</button>
    </p>
  ) : null;
}
const supported = (site: OrderSite, url: string) => {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      (site === '京东' ? /(^|\.)jd\.com$/ : /(^|\.)(?:taobao|tmall|alipay)\.com$/).test(u.hostname)
    );
  } catch {
    return false;
  }
};
export function PersonalWebsite({site, ready, onBack}: {site: OrderSite; ready: boolean; onBack: () => void}) {
  const [session, setSession] = useState<ChromeSession>();
  return (
    <main className="douyin-app">
      <header className="pa-sitebar">
        <button onClick={onBack}>{uiText('返回消费账本')}</button>
        <h1>{site}{uiText('订单')}</h1>
        <a href={orderHomes[site]} target="_blank" rel="noreferrer">{uiText('单独打开原站 ↗')}</a>
      </header>
      {session && <SiteControls site={site} ready={ready} session={session} />}
      <ChromeBrowser
        homepage
        online={ready}
        active={ready}
        website={(url) => supported(site, url)}
        onSession={setSession}
      />
    </main>
  );
}
