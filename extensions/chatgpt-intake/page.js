// This function is injected only into the dedicated tab created for this intake.
// No cookies, account tokens, private APIs or assistant answers are extracted.
export function pageStep(task, mode) {
  const marker = 'BUTLER-' + task.id;
  const url = /^\/(?:c\/[A-Za-z0-9-]+)?$/.test(location.pathname) ? location.origin + location.pathname : undefined;
  if (location.origin !== 'https://chatgpt.com') return { event: 'login' };
  const sent = [...document.querySelectorAll('[data-message-author-role="user"]')].some(e => e.textContent.includes(marker));
  if (sent) return { event: 'sent', url };
  if (mode === 'observe') return { event: 'send_unknown', url };
  const buttons = [...document.querySelectorAll('button,a')];
  const visible = e => !!e.getClientRects().length;
  const label = e => (e.getAttribute('aria-label') || e.textContent || '').trim();
  if (location.pathname.startsWith('/plugins/')) {
    const start = buttons.find(e => visible(e) && /^(在聊天中试用|Try in chat|Start chat)$/i.test(label(e)));
    if (start && mode === 'prepare') { start.click(); return { event: 'loading' }; }
    return { event: 'loading' };
  }
  if (buttons.some(e => visible(e) && /^(登录|Log in|Verify you are human|验证您是真人)$/i.test(label(e)))) return { event: 'login', url };
  if (location.pathname !== '/') return { event: 'page_changed', url };
  const editor = document.querySelector('#prompt-textarea[contenteditable="true"], [contenteditable="true"][role="textbox"]');
  if (!editor || !visible(editor) || !editor.textContent.includes('Mac 管家')) return { event: 'loading', url };
  if (mode === 'prepare') {
    if (!editor.textContent.includes(marker)) {
      // Preserve the app mention already inserted by ChatGPT's "Try in chat" action.
      const text = editor.textContent.replace('Mac 管家 · DSH 执行', '').trim();
      if (text) return { event: 'page_changed', url };
      editor.focus();const selection = getSelection(), range = document.createRange();
      range.selectNodeContents(editor);range.collapse(false);selection.removeAllRanges();selection.addRange(range);
      document.execCommand('insertText', false, '\n' + task.prompt);
    }
    return { event: editor.textContent.includes(marker) ? 'prepared' : 'page_changed', url };
  }
  const send = buttons.find(e => visible(e) && (/^(发送|Send|Send prompt)$/i.test(label(e)) || e.getAttribute('data-testid') === 'send-button'));
  if (!editor.textContent.includes(marker) || !send || send.disabled || send.getAttribute('aria-disabled') === 'true') return { event: 'send_unknown', url };
  send.click();return { event: 'sent', url };
}
