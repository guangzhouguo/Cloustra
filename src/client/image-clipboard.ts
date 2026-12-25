interface ClipboardFileItem {
  kind: string;
  type: string;
  getAsFile(): File | null;
}
interface PasteData {
  files?: ArrayLike<File>;
  items?: ArrayLike<ClipboardFileItem>;
  getData(format: string): string;
}
interface ImageClipboard { read(): Promise<ClipboardItem[]> }

function isImage(file: File): boolean {
  return file.type.startsWith('image/') || !file.type && /\.(?:png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i.test(file.name);
}

/** Read only real image files supplied by this user-initiated paste event. */
export function imagePastePayload(data: PasteData | null): { files: File[]; preventDefault: boolean } {
  if (!data) return { files: [], preventDefault: false };
  const files = Array.from(data.files ?? []).filter(isImage);
  const unmatched = [...files];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue;
    let file: File | null;
    try { file = item.getAsFile(); } catch { continue; }
    if (!file || !isImage(file)) continue;
    // files and items are two views of the same clipboard entries. Match once
    // across those views, while preserving distinct entries within each view.
    const duplicate = unmatched.findIndex(candidate => candidate === file || candidate.name === file.name && candidate.size === file.size && candidate.type === file.type);
    if (duplicate >= 0) unmatched.splice(duplicate, 1);
    else files.push(file);
  }
  let text = '';
  try { text = data.getData('text/plain'); } catch { /* Native text paste remains available. */ }
  return { files, preventDefault: files.length > 0 && !text };
}

/** Call directly inside the click handler: WebKit requires its user gesture. */
export async function readClipboardImages(clipboard: ImageClipboard | undefined, originals?: (html:string)=>File[]|undefined): Promise<File[]> {
  if (!clipboard?.read) throw new Error('当前浏览器不能直接读取图片，请长按输入框粘贴，或用“添加图片”选择照片。');
  try {
    // No awaited permission check, timer, or other async work may precede read().
    const items = await clipboard.read();
    if (originals && items.length===1 && items[0].types.includes('text/html')) {
      try {
        const files=originals(await (await items[0].getType('text/html')).text());
        if(files?.length)return files;
      } catch { /* A clipboard may expose only its native image representation. */ }
    }
    const files = await Promise.all(items.map(async (item, index) => {
      const type = item.types.includes('image/png') ? 'image/png' : item.types.find(type => type.startsWith('image/'));
      if (!type) return null;
      const blob = await item.getType(type);
      const extension = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'image/avif': 'avif', 'image/bmp': 'bmp' } as Record<string, string>)[type] || 'image';
      return new File([blob], `粘贴图片-${index + 1}.${extension}`, { type: blob.type || type });
    }));
    return files.filter((file): file is File => file !== null);
  } catch {
    throw new Error('暂时无法读取剪贴板图片。请在系统提示中允许粘贴，或用“添加图片”选择照片。');
  }
}
