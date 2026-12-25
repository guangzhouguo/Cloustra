import {visualizationAssetHeaders} from './visualization-assets.js';
import {chromeSurfaceAssetHeaders} from './chrome-surface-assets.js';
import {wordProjectionAssetHeaders} from './word-projection-assets.js';
/** Only the active PhotoCraft initializer may run inline; private API frames stay closed. */
export function paintAssetHeaders(path:string):Record<string,string>|null {
  const word=wordProjectionAssetHeaders(path);if(word)return word;
  const chrome=chromeSurfaceAssetHeaders(path);if(chrome)return chrome;
  const visualization=visualizationAssetHeaders(path);if(visualization)return visualization;
  if(/^(?:\/_developer-preview\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95})?\/tools\/direct-download\/1\/bridge\.html$/.test(path))return {
    'X-Frame-Options':'SAMEORIGIN',
    'Cache-Control':'no-cache',
    'Content-Security-Policy':"default-src 'none'; script-src 'sha256-KP0haq3BHG3OtLJoCSmDk2EcMN9peCYf7Ljp4C41GC8='; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
  };
  if(!/^\/tools\/photocraft\/0\.7\.0-butler\.4\/(?:index\.html|photocraft-web-[a-f0-9]+(?:_bg\.wasm|\.js)|release\.json|LICENSE-(?:MIT|APACHE|brand\.txt)|ATTRIBUTION\.md|HOSTING\.md|NOTICE)$/.test(path))return null;
  return {
    'X-Frame-Options':'SAMEORIGIN',
    'Content-Security-Policy':"default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-2eU4AQ7+5oB5DOVlU39/0Zs/XGIVho6pzC5syyLfrAU='; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self' blob:; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
  };
}
