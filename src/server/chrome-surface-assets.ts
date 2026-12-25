/** The asset path binds the only permitted script. Works for immutable releases. */
export function chromeSurfaceAssetHeaders(path:string):Record<string,string>|null{
 const match=/^\/tools\/chrome-surface\/([a-f0-9]{64})\/bridge\.html$/.exec(path);if(!match)return null;
 return {'X-Frame-Options':'SAMEORIGIN','Content-Security-Policy':"sandbox allow-scripts; default-src 'none'; script-src 'sha256-"+Buffer.from(match[1],'hex').toString('base64')+"'; style-src 'unsafe-inline'; img-src blob:; font-src blob:; media-src blob:; connect-src 'none'; object-src 'none'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"};
}
