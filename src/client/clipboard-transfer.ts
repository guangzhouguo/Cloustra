import { CLIPBOARD_TEXT_LIMIT, clipboardTextSize } from '../shared/clipboard';

export function validateClipboardText(text: string): string {
  if (!text.length) throw Error('剪贴板中没有文字，请复制文字或链接后重试。');
  if (clipboardTextSize(text) > CLIPBOARD_TEXT_LIMIT) throw Error('文字超过 256 KB，请分段复制。');
  return text;
}
