/** An opaque sandbox receives already-authorized HTML by postMessage.
 * This policy never applies to application pages, APIs or arbitrary HTML files. */
export function visualizationAssetHeaders(path:string):Record<string,string>|null{
 if(!/^(?:\/_developer-preview\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95})?\/tools\/visualization\/1\/index\.html$/.test(path))return null;
 const resources='blob: data: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://esm.sh https://fonts.bunny.net https://fonts.googleapis.com https://fonts.gstatic.com https://unpkg.com';
 // Codex diagrams use versioned ES modules. Do not grant the chart CDN
 // access to other resource types or relax the ordinary HTML preview.
 const chartScripts='https://persistent.oaistatic.com/plugins/visualize/charts/';
 return {'X-Frame-Options':'SAMEORIGIN','Cache-Control':'no-cache','Content-Security-Policy':`sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline' ${resources} ${chartScripts}; style-src 'unsafe-inline' ${resources}; img-src ${resources}; font-src ${resources}; media-src ${resources}; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`};
}
