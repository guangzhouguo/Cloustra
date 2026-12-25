import { expect, it } from 'vitest';
import { imagePastePayload, readClipboardImages } from './image-clipboard';

const picture = (name = 'image.png') => new File(['pixel'], name, { type: 'image/png', lastModified: 123 });
const item = (file: File) => ({ kind: 'file', type: file.type, getAsFile: () => file });

it('uploads a clipboard picture once when files and items expose cloned copies of it', () => {
  const original = picture();
  const other = picture('second.png');
  const payload = imagePastePayload({ files: [original], items: [item(picture()), item(other)], getData: () => '' });
  expect(payload.files).toEqual([original, other]);
  expect(payload.preventDefault).toBe(true);
});

it('supports item-only image paste and ignores file items which are not images', () => {
  const image = picture();
  const pdf = new File(['pdf'], 'paper.pdf', { type: 'application/pdf' });
  expect(imagePastePayload({ files: [], items: [item(pdf), item(image)], getData: () => '' }).files).toEqual([image]);
});

it('leaves ordinary text and mixed image/text native paste untouched', () => {
  expect(imagePastePayload({ files: [], items: [], getData: () => 'ordinary text' })).toEqual({ files: [], preventDefault: false });
  const image = picture();
  expect(imagePastePayload({ files: [image], items: [], getData: () => 'caption' })).toEqual({ files: [image], preventDefault: false });
});

it('never extracts or loads image URLs from copied HTML or text', () => {
  expect(imagePastePayload({ files: [], items: [{ kind: 'string', type: 'text/html', getAsFile: () => null }], getData: () => '<img src="https://example.com/private.png">' }).files).toEqual([]);
});

it('starts clipboard.read synchronously and chooses only one image representation for each clipboard item', async () => {
  let invoked = false;
  let resolve!: (items: ClipboardItem[]) => void;
  const pending = readClipboardImages({ read: () => { invoked = true; return new Promise<ClipboardItem[]>(done => { resolve = done; }); } });
  expect(invoked).toBe(true);
  const requested: string[] = [];
  resolve([{ types: ['text/html', 'image/jpeg', 'image/png'], presentationStyle: 'unspecified', getType: async (type: string) => { requested.push(type); return new Blob(['pixel'], { type }); } } as ClipboardItem]);
  const files = await pending;
  expect(requested).toEqual(['image/png']);
  expect(files).toHaveLength(1);
  expect(files[0].type).toBe('image/png');
  expect(files[0].name).toMatch(/\.png$/);
});

it('reports clipboard denial or missing support with a usable image-picker fallback', async () => {
  await expect(readClipboardImages(undefined)).rejects.toThrow('选择照片');
  await expect(readClipboardImages({ read: async () => { throw new DOMException('denied', 'NotAllowedError'); } })).rejects.toThrow('选择照片');
});
