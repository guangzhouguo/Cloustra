import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, unlinkSync, symlinkSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { crc32 } from 'node:zlib';
import { Store } from '../src/server/store.js';
import { CodexImages } from '../src/server/codex-images.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==', 'base64');
const validFormats = [
  { name: 'JPEG', mime: 'image/jpeg', bytes: Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAgADADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDkqKKK+JP6gCvSq81r0qvKzP7Pz/Q/nPx//wCZf/3F/wDcYUUUV5R/OZ89UUUV/oAfrwV9x18OV9x1/Mv0jP8AmW/9xf8A3EfQ5D/y8+X6hRRRX8yH0J//2Q==', 'base64') },
  { name: 'animated GIF', mime: 'image/gif', bytes: Buffer.from('R0lGODlhMAAgAIEAAPDcKCjcKPAoKCgo8CH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAMAAgAAAIsAAFCBxIsKDBgQESKlzIsKHCgxAjOpxIMaLFghQzMrzIUYDGjwE6XgSpUaRFkhlNSkQ5USVEli1dGoTpUOZMmhttEsSZU6dAngt9IgSaUOhPoiGNIk0qdOmAp1CjSp0KFYDVq1izar1KtavXrWDDeh0rNazZrGTTDjjLFoBasm3Pvh0b1+zcr3XB3u2aV+/eqX23/gUcGO3gqIUNH36aGOviqo2tPmYc2e3kypYfYw4IACH5BAEKAAEALAAAAAAwACAAgRQeKAAAAAAAAAAAAAhBAAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWLGDNq3Mixo8ePIEOKHEmypMmTKFOqXMmypcuXMGPKnEmzps2ZAQEAOw==', 'base64') },
  { name: 'WebP', mime: 'image/webp', bytes: Buffer.from('UklGRkYAAABXRUJQVlA4TDkAAAAvL8AHAB8gFkwGmP8VmFgw0Zr/FU4IAoEknP0pxpr/+ELBoKZtI6gkS/JIvpk7R/R/AgqNmTUKMwMA', 'base64') },
];
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'butler-upload-images-'));
  const store = new Store(join(root, 'state.sqlite'));
  const images = new CodexImages({ dataDir: root, store });
  cleanups.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, store, images };
}

it('stores a phone screenshot with a native image extension and resolves only its managed ID', async () => {
  const { root, store, images } = fixture();
  const attachment = await images.save(png, '../../手机截图.jpg');
  expect(attachment.mimeType).toBe('image/png');
  expect(attachment.name).toBe('手机截图.png');
  expect(attachment.url).toBe(`/api/attachments/${attachment.id}`);
  expect(JSON.stringify(attachment)).not.toContain(root);
  const paths = await images.resolve([attachment.id]);
  expect(paths).toEqual([store.getAttachment(attachment.id)!.path]);
  expect(paths[0]).toMatch(/\.png$/);
  expect(readFileSync(paths[0])).toEqual(png);
});

it.each(validFormats)('preserves original $name bytes while validating the image', async ({ bytes, mime }) => {
  const { images, store } = fixture();
  const image = await images.save(bytes, 'photo');
  expect(image.mimeType).toBe(mime);
  const [path] = await images.resolve([image.id]);
  expect(path).toBe(store.getAttachment(image.id)!.path);
  expect(readFileSync(path)).toEqual(bytes);
});

it('refuses non-images, oversized images, missing IDs and duplicate IDs', async () => {
  const { images } = fixture();
  for (const bytes of [Buffer.from('<svg onload="alert(1)"/>'), Buffer.from('not a PNG'), Buffer.alloc(0)]) {
    await expect(images.save(bytes, 'image.png')).rejects.toMatchObject({ status: 400 });
  }
  await expect(images.save(Buffer.alloc(20 * 1024 * 1024 + 1), 'large.png')).rejects.toMatchObject({ status: 413 });
  await expect(images.resolve(['00000000-0000-4000-8000-000000000000'])).rejects.toMatchObject({ status: 400 });
  const file = await images.save(png, 'photo.png');
  await expect(images.resolve([file.id, file.id])).rejects.toMatchObject({ status: 400 });
});

it('refuses arbitrary stored file paths, replaced files and symlinks before native dispatch', async () => {
  const { root, store, images } = fixture();
  const external = join(root, 'outside.png'); writeFileSync(external, png);
  store.addAttachment({ id: '00000000-0000-4000-8000-000000000000', name: 'outside.png', mimeType: 'image/png', size: png.length, path: external });
  await expect(images.resolve(['00000000-0000-4000-8000-000000000000'])).rejects.toMatchObject({ status: 400 });
  const file = await images.save(png, 'photo.png');
  const path = store.getAttachment(file.id)!.path;
  writeFileSync(path, 'not an image');
  await expect(images.resolve([file.id])).rejects.toMatchObject({ status: 400 });
  unlinkSync(path); symlinkSync(external, path);
  await expect(images.resolve([file.id])).rejects.toMatchObject({ status: 400 });
});

it('rejects image headers and readable dimensions without decodable pixels, leaving no uploaded files', async () => {
  const { root, images, store } = fixture();
  const headerOnly = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  // ImageIO can read this old fixture's 1x1 dimensions, but cannot decode its pixels.
  const brokenPixels = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6VQAAAAASUVORK5CYII=', 'base64');
  for (const bytes of [headerOnly, brokenPixels]) {
    await expect(images.save(bytes, 'broken.png')).rejects.toMatchObject({ status: 400 });
    expect(readdirSync(join(root, 'codex-images'))).toEqual([]);
  }
  expect(store.getAttachment('00000000-0000-4000-8000-000000000000')).toBeNull();
});

it('rejects an image whose declared pixel count exceeds the decoder limit', async () => {
  const { root, images } = fixture();
  const tooManyPixels = Buffer.from(png);
  tooManyPixels.writeUInt32BE(100001, 16);
  tooManyPixels.writeUInt32BE(1000, 20);
  tooManyPixels.writeUInt32BE(crc32(tooManyPixels.subarray(12, 29)), 29);
  await expect(images.save(tooManyPixels, 'large-dimensions.png')).rejects.toMatchObject({ status: 400 });
  expect(readdirSync(join(root, 'codex-images'))).toEqual([]);
});

it('hides local paths when an image directory cannot be created', async () => {
  const { root, images } = fixture();
  writeFileSync(join(root, 'codex-images'), 'directory collision');
  await expect(images.save(png, 'photo.png')).rejects.toMatchObject({ status: 400 });
  await expect(images.save(png, 'photo.png')).rejects.not.toThrow(root);
});

it('removes the uploaded file and hides local paths if attachment registration fails', async () => {
  const { root } = fixture();
  const images = new CodexImages({ dataDir: root, store: {
    getAttachment: () => null,
    addAttachment: () => { throw new Error(`Database unavailable at ${root}/state.sqlite`); },
  } });
  await expect(images.save(png, 'photo.png')).rejects.toMatchObject({ status: 400 });
  expect(readdirSync(join(root, 'codex-images'))).toEqual([]);
});

(process.platform === 'darwin' ? it : it.skip)('converts an iPhone HEIC photo into a readable JPEG before sending', async () => {
  const { images, store } = fixture();
  const bytes = readFileSync(new URL('./fixtures/codex-upload.heic', import.meta.url));
  const image = await images.save(bytes, '手机照片.HEIC');
  expect(image.mimeType).toBe('image/jpeg');
  expect(image.name).toBe('手机照片.jpg');
  const [path] = await images.resolve([image.id]);
  expect(path).toBe(store.getAttachment(image.id)!.path);
  expect(readFileSync(path).subarray(0, 3)).toEqual(Buffer.from([255, 216, 255]));
});
