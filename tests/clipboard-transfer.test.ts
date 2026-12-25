import {expect, it} from 'vitest';
import {validateClipboardText} from '../src/client/clipboard-transfer';
import {CLIPBOARD_TEXT_LIMIT} from '../src/shared/clipboard';

it('limits board text by UTF-8 byte length and rejects empty submissions', () => {
  expect(validateClipboardText('a'.repeat(CLIPBOARD_TEXT_LIMIT))).toHaveLength(CLIPBOARD_TEXT_LIMIT);
  expect(() => validateClipboardText('界'.repeat(CLIPBOARD_TEXT_LIMIT / 2))).toThrow('256 KB');
  expect(() => validateClipboardText('')).toThrow('没有文字');
});
