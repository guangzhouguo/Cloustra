import {randomBytes} from 'node:crypto';
import {phoneDeskClient} from './phone-desk-client.js';
import {phoneDeskStyle} from './phone-desk-style.js';

const logo='<svg class="logo" viewBox="0 0 36 36" aria-hidden="true"><path fill="currentColor" d="M5 18C4 9 9 3 18 3s14 6 13 15l-1 5q0 2 2 1.5 4-1 2 3-4 4-9 0-3 10-7 2-4 8-7-2-6 5-10-1 0-3 3-2 2 1 1-6Z"/><rect x="9" y="10" width="18" height="12" rx="6" fill="var(--paper)"/><path d="M15 15v2m7-2v2" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/></svg>';
const icon=(d:string)=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const tabs=[
 ['chat','手机对话','M21 12a9 9 0 0 1-13 8l-5 1 1-5A9 9 0 1 1 21 12ZM8 10h8m-8 4h5'],
 ['apps','手机应用','M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z'],
 ['access','应用授权','m12 2 8 3v6q0 7-8 11-8-4-8-11V5Zm-3 10 2 2 5-5'],
 ['records','任务记录','M3 11a9 9 0 1 1 2 7M3 5v6h5m4-4v5l4 2'],
];

/** Self-contained for older authenticated gateways. Keep untrusted values out of markup. */
export function phoneChatPage(){
 const nonce=randomBytes(20).toString('base64');
 const policy=`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`;
 const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>手机对话 · 云舱</title><style nonce="${nonce}">${phoneDeskStyle}</style>
 <header>${logo}<b>云舱</b><span class="crumb">›　设备　›</span>${icon('M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2ZM11 18h2')}
 <h1 id="name">手机对话</h1><small id="presence" role="status">正在连接…</small></header>
 <div class="workspace"><aside>
 <button id="new">${icon('M5 12h14M12 5v14')}新任务</button>
 <nav>${tabs.map(([id,title,d])=>`<button data-view="${id}">${icon(d)}${title}</button>`).join('')}</nav>
 <div id="recent"><small>最近任务</small><div id="shortcuts"></div></div>
 <button id="hold" disabled>暂停接收任务</button></aside>
 <main>
 <div id="title"><h2 id="heading">手机对话</h2><small id="badge"></small>
 <button id="steps" hidden aria-expanded="false">${icon('M10 6h11M10 12h11M10 18h11M3 6h2m-2 6h2m-2 6h2')}执行步骤</button></div>
 <div id="info" role="status"></div><div id="error" role="alert"></div>
 <section id="chat"><div id="flow" hidden></div>
 <div id="history" aria-label="与手机的对话" aria-live="polite">
 <div id="prompts" hidden>${logo}<h3>想让这部手机做什么？</h3>
 <div id="examples"><button>查手机电量</button><button>让手机振动</button><button>查看备份状态</button>
 <button data-apps hidden>查看应用列表</button><button data-apps hidden>查明天的高铁</button><button data-apps hidden>汇总快递</button></div></div>
 <article hidden><p id="user"></p><div class="answer">${logo}<div><p id="reply"></p>
 <div id="result"></div><div id="actions"></div></div></div></article>
 </div>
 <form><textarea rows="2" maxlength="1800" aria-label="手机指令" placeholder="告诉这部手机要做什么…"></textarea>
 <footer><label>${icon(tabs[1][2])}<select id="scope" aria-label="选择应用"><option value="">自动选择应用</option></select></label>
 <button disabled aria-label="发送">${icon('M12 20V4m-7 7 7-7 7 7')}</button></footer></form>
 </section>
 <section id="directory" hidden><div id="tools"><input type="search" aria-label="搜索应用" placeholder="搜索名称或包名"><button id="refresh">刷新列表</button></div>
 <p id="intro"></p><div id="list"></div></section>
 <section id="records" hidden></section>
 </main></div><script nonce="${nonce}">${phoneDeskClient}</script></html>`;
 return {html,policy};
}
