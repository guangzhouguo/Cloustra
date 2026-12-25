import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import * as publicSettings from '../src/client/PublicAccessSettings';

const token = 'a'.repeat(43);
it('rejects invitation links outside the configured origin or carrying extra credentials', () => {
  expect(publicSettings.safePublicInvitationUrl(`https://124.222.223.85/#invite=${token}`, 'https://124.222.223.85', token)).toBe(`https://124.222.223.85/#invite=${token}`);
  for (const url of [`https://attacker.example/#invite=${token}`, `http://124.222.223.85/#invite=${token}`, `https://124.222.223.85/?invite=${token}`, `https://124.222.223.85/#invite=${token}&extra=1`, `https://user:pass@124.222.223.85/#invite=${token}`]) {
    expect(publicSettings.safePublicInvitationUrl(url, 'https://124.222.223.85', token)).toBeNull();
  }
});

it('shows paired public devices and removes expired invitations from the share panel', () => {
  const props = { admin: { enabled: true, origin: 'https://124.222.223.85', devices: [{ id: 'phone-1', deviceName: 'My Phone', expiresAt: '2030-01-01T00:00:00Z' }] }, invitation: { token, url: `https://124.222.223.85/#invite=${token}`, expiresAt: '2026-10-11T13:00:00Z' }, pending: '', onInvite: () => {}, onRevoke: () => {}, onCopy: () => {}, onRefresh: () => {} };
  const active = renderToStaticMarkup(<publicSettings.PublicAccessPanel {...props} now={Date.parse('2026-10-11T12:59:00Z')}/>);
  expect(active).toContain('My Phone');
  expect(active).toContain('移除');
  expect(active).toContain(`#invite=${token}`);
  expect(active).not.toContain('Tailscale');
  const expired = renderToStaticMarkup(<publicSettings.PublicAccessPanel {...props} now={Date.parse('2026-10-11T13:00:00Z')}/>);
  expect(expired).not.toContain(token);
  expect(expired).toContain('已过期');
});


it('labels devices with no expiry as long-term login and keeps revocation available', () => {
  const html=renderToStaticMarkup(<publicSettings.PublicAccessPanel admin={{enabled:true,origin:'https://124.222.223.85',devices:[{id:'phone',deviceName:'My Phone',expiresAt:null}]}} invitation={null} pending="" now={Date.now()} onInvite={()=>{}} onRevoke={()=>{}} onCopy={()=>{}} onRefresh={()=>{}}/>);
  expect(html).toContain('长期有效');
  expect(html).not.toContain('时间未提供');
  expect(html).toContain('移除');
});

it('shows an existing password as configured without presenting a blank replacement field', () => {
  const html = renderToStaticMarkup(<publicSettings.PublicPasswordSettings enabled={true} editing={false} pending={false} password="" confirmation="" onEdit={()=>{}} onPassword={()=>{}} onConfirmation={()=>{}} onSave={()=>{}} onDisable={()=>{}}/>);
  expect(html).toContain('已设置');expect(html).toContain('更换密码');
  expect(html).not.toContain('<input');expect(html).not.toContain('12');
});
it('allows a custom replacement only after matching confirmation, and does not echo the saved password', () => {
  const props={enabled:true,editing:true,pending:false,password:'7',confirmation:'7',onEdit:()=>{},onPassword:()=>{},onConfirmation:()=>{},onSave:()=>{},onDisable:()=>{}};
  const html=renderToStaticMarkup(<publicSettings.PublicPasswordSettings {...props}/>);
  expect(html).toContain('留空不会修改现有密码');expect(html).not.toMatch(/maxlength|pattern=|minlength/i);
  expect(html).not.toContain('disabled=""');
  const empty=renderToStaticMarkup(<publicSettings.PublicPasswordSettings {...props} password="" confirmation=""/>);
  expect(empty).toMatch(/type="submit"[^>]*disabled/);
});
