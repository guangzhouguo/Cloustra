import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {zipSync,strToU8} from 'fflate';
const varint=n=>{const bytes=[];do{let b=n&127;n=Math.floor(n/128);if(n)b|=128;bytes.push(b);}while(n);return Buffer.from(bytes);};
const field=(id,value)=>Buffer.concat([varint(id*8+2),varint(value.length),value]);
export function extensionFixture({websiteURL='http://127.0.0.1/',version='1.0.0',keyPair=generateKeyPairSync('rsa',{modulusLength:2048})}={}){
 const {privateKey,publicKey}=keyPair;const key=publicKey.export({type:'spki',format:'der'}),rawId=createHash('sha256').update(key).digest().subarray(0,16);
 const id=[...rawId].map(n=>String.fromCharCode(97+(n>>4),97+(n&15))).join('');
 const manifest={manifest_version:3,name:'Isolated extension fixture',version,permissions:['storage'],optional_permissions:['notifications'],host_permissions:['http://127.0.0.1/*'],content_scripts:[{matches:['http://127.0.0.1/*'],js:['content.js']}],action:{default_popup:'popup.html'}};
 const popup='<!doctype html><h1>Extension fixture popup</h1>'+[
  `<a id="new-tab" target="_blank" href="${new URL('new-tab',websiteURL).href}">New tab</a>`,
  `<a id="same-window" href="${new URL('same-window',websiteURL).href}">Same window</a>`,
  '<a id="blocked" target="_blank" href="data:text/plain,blocked">Blocked protocol</a>',
 ].join('');
 const archive=Buffer.from(zipSync({'manifest.json':strToU8(JSON.stringify(manifest)),'content.js':strToU8("document.documentElement.dataset.extensionFixture='loaded';"),'popup.html':strToU8(popup)}));
 const signed=field(1,rawId),length=Buffer.alloc(4);length.writeUInt32LE(signed.length);
 const signature=sign('sha256',Buffer.concat([Buffer.from('CRX3 SignedData\0'),length,signed,archive]),privateKey);
 const proof=Buffer.concat([field(1,key),field(2,signature)]),header=Buffer.concat([field(2,proof),field(10000,signed)]),prefix=Buffer.alloc(12);prefix.write('Cr24');prefix.writeUInt32LE(3,4);prefix.writeUInt32LE(header.length,8);
 return {id,keyPair,manifest,bytes:Buffer.concat([prefix,header,archive])};
}
