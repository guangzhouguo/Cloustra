/** Snapshots are immutable by build ID. Cache their static bytes in the browser,
 * while documents, selection, metadata and API responses remain live. */
export const previewAssetCacheControl='private, max-age=31536000, immutable';

export function cacheablePreviewAsset(path:string):boolean {
 const match=/^\/_developer-preview\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/(.+)$/.exec(path);
 if(!match||/[\\?#%\x00-\x1f\x7f]/.test(path))return false;
 const asset=match[1];
 return !asset.split('/').some(part=>!part||part.startsWith('.'))&&/\.(?:m?js|css|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|wasm)$/i.test(asset);
}
