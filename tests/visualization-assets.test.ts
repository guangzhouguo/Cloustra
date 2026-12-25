import {expect,it} from 'vitest';
import {visualizationAssetHeaders} from '../src/server/visualization-assets';
import {paintAssetHeaders} from '../src/server/paint-assets';
it('requires an opaque script sandbox and keeps private APIs and framing closed',()=>{
 const path='/tools/visualization/1/index.html',headers=visualizationAssetHeaders(path)!;
 expect(paintAssetHeaders(path)).toEqual(headers);
 const csp=headers['Content-Security-Policy'];
 for(const rule of ["sandbox allow-scripts;","default-src 'none'","connect-src 'none'","frame-src 'none'","form-action 'none'","frame-ancestors 'self'"])expect(csp).toContain(rule);
 const chartRules=csp.split('; ').filter(rule=>rule.includes('persistent.oaistatic.com'));
 expect(chartRules).toHaveLength(1);
 expect(chartRules[0]).toMatch(/^script-src .* https:\/\/persistent\.oaistatic\.com\/plugins\/visualize\/charts\/$/);
 expect(csp).not.toContain('allow-same-origin');expect(csp).not.toContain("connect-src 'self'");
 expect(visualizationAssetHeaders('/_developer-preview/r/development-123'+path)).toEqual(headers);
 for(const value of ['/','/api/host/files/download',path+'/extra','/tools/visualization/2/index.html','/tools/visualization/1/../../index.html'])expect(visualizationAssetHeaders(value)).toBeNull();
});
