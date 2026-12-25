/** Only the bundled first-party projection frame. It communicates through the authenticated parent. */
export function wordProjectionAssetHeaders(path:string):Record<string,string>|null{
 if(!/^(?:\/_developer-preview\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95})?\/tools\/word-projection\/1\/index\.html$/.test(path))return null;
 return {'X-Frame-Options':'SAMEORIGIN','Cache-Control':'no-cache','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; worker-src 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"};
}
