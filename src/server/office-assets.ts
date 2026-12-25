/** Keep WebAssembly shaping and editor-only styles inside the Word document frame. */
export function officeAssetHeaders(path:string):Record<string,string>|null {
  if(!/^(?:\/_developer-preview(?:\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95})?)?\/office\.html$/.test(path))return null;
  return {'X-Frame-Options':'SAMEORIGIN','Content-Security-Policy':"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"};
}
