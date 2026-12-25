import {expect,it} from 'vitest';
import {vpnNodeSettings,vpnTunnelConfig} from '../src/server/ssh-vpn-node';

it('isolates one SSH destination and matches the configured VPN node name literally',()=>{
 const settings=vpnNodeSettings.parse({executable:'D:\\VPN\\verge-mihomo.exe',profile:'D:\\VPN\\profile.yaml',node:'Node (A)+[2].hk$'});
 const config=vpnTunnelConfig(settings,{host:'cloud.example',port:2222});
 const selector=new RegExp(config['proxy-providers'].existing.filter);
 expect(selector.test(settings.node)).toBe(true);
 expect(selector.test('Node AAA2xhk')).toBe(false);
 expect(selector.test(settings.node+' extra')).toBe(false);
 expect(config.tunnels).toEqual([{network:['tcp'],address:'127.0.0.1:0',target:'cloud.example:2222',proxy:'cloustra-ssh'}]);
 expect(config['proxy-groups'][0]['empty-fallback']).toBe('REJECT');
 expect(config.rules).toEqual(['MATCH,REJECT']);
 expect(config['proxy-providers'].existing).toMatchObject({type:'file',path:settings.profile});
 expect(vpnNodeSettings.safeParse({...settings,executable:'D:\\VPN\\other.exe'}).success).toBe(false);
 expect(vpnNodeSettings.safeParse({...settings,profile:'\\\\remote\\share\\settings.yaml'}).success).toBe(false);
});
