import {execFile} from 'node:child_process';
import {getServers,Resolver} from 'node:dns/promises';
import {BlockList,isIP} from 'node:net';
import {connect as connectTls} from 'node:tls';
import type {BrowserAddress} from './upstream.js';

const synthetic=new BlockList();
synthetic.addSubnet('198.18.0.0',16,'ipv4');
synthetic.addSubnet('2001:2::',64,'ipv6');
export function syntheticAddress({address}:BrowserAddress):boolean {
  const family=isIP(address);
  return family!==0&&!address.includes('%')&&synthetic.check(address,family===4?'ipv4':'ipv6');
}

/** Conservative globally routable address allowlist; mapped/tunnel IPv6 is excluded. */
export function isPublicAddress(address:string):boolean {
  if(isIP(address)===4){
    const [a,b,c]=address.split('.').map(Number);
    return !(a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||
      (a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&(b===168||
      (b===0&&(c===0||c===2))||(b===88&&c===99)))||(a===198&&(b===18||b===19||(b===51&&c===100)))||
      (a===203&&b===0&&c===113));
  }
  if(isIP(address)!==6||address.includes('.')||address.includes('%'))return false;
  const parts=address.toLowerCase().split(':');
  const a=parseInt(parts[0]||'0',16),b=parseInt(parts[1]||'0',16);
  return a>=0x2000&&a<=0x3fff && !(a===0x2001&&(b<0x200||b===0xdb8))&&a!==0x2002&&!(a===0x3fff&&b<0x1000);
}
// Some access networks pair a wrong public A record with this unusable
// Teredo sentinel. Discard the whole answer and resolve independently.
const markers=new BlockList();
markers.addAddress('2001::1','ipv6');
function isUplinkMarker(record:BrowserAddress):boolean {
  return syntheticAddress(record)||(record.family===6&&markers.check(record.address,'ipv6'));
}

export function confirmUplinkHttps(host:string,address:string,signal:AbortSignal):Promise<boolean>{
  signal.throwIfAborted();
  return new Promise(resolve=>{
    // This probe carries only the TLS handshake. The browser still checks its
    // own connection, including hostname and certificate, before sending HTTP.
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(1500)]);
    const socket=connectTls({host:address,port:443,servername:host,rejectUnauthorized:true});
    const cancel=()=>socket.destroy();
    deadline.addEventListener('abort',cancel,{once:true});
    socket.once('secureConnect',()=>{socket.destroy();resolve(true);});
    socket.once('error',()=>{socket.destroy();resolve(false);});
    socket.once('close',()=>{deadline.removeEventListener('abort',cancel);resolve(false);});
    if(deadline.aborted)cancel();
  });
}

// ipconfig selects the first active service with the requested DHCP option
// when the interface is empty. Re-discover it after a Wi-Fi/Ethernet switch.
let discovery:{until:number;servers:Promise<string[]>}|undefined;
export function networkDnsServers():Promise<string[]> {
  if(process.platform!=='darwin')return Promise.resolve(getServers());
  if(discovery&&Date.now()<discovery.until)return discovery.servers;
  const servers=new Promise<string[]>(resolve=>{
    execFile('/usr/sbin/ipconfig',['getoption','','domain_name_server'],{timeout:750,maxBuffer:4096},(error,stdout)=>{
      const dhcp=error?[]:stdout.trim().split(/\s+/).filter(ip=>isIP(ip)!==0);
      resolve(dhcp.length?dhcp:getServers());
    });
  });
  discovery={until:Date.now()+3000,servers};
  return servers;
}

// Undefined means the network could not resolve the synthetic address.
// Negative and non-public answers remain authoritative for the caller.
export async function resolveOnNetwork(host:string,servers:string[],signal:AbortSignal):Promise<BrowserAddress[]|undefined>{
  signal.throwIfAborted();
  if(!servers.length)return;
  const resolver=new Resolver({timeout:1000,tries:1});
  resolver.setServers(servers);
  const cancel=()=>resolver.cancel();
  signal.addEventListener('abort',cancel,{once:true});
  try{
    const query=async(family:4|6)=>{
      try{
        const answers=await (family===4?resolver.resolve4(host):resolver.resolve6(host));
        return answers.map(address=>({address,family}));
      }catch(error){
        const code=(error as NodeJS.ErrnoException).code;
        if(code==='ENODATA'||code==='ENOTFOUND')return [];
        throw error;
      }
    };
    const results=await Promise.allSettled([query(4),query(6)]);
    signal.throwIfAborted();
    const answers=results.flatMap(result=>result.status==='fulfilled'?result.value:[]);
    const failed=results.find(result=>result.status==='rejected');
    if(failed){
      if(results.every(result=>result.status==='rejected'))return;
      // Do not authorize a connection with an incomplete view of a DNS answer.
      throw failed.reason;
    }
    if(answers.some(isUplinkMarker)&&answers.every(answer=>isUplinkMarker(answer)||isPublicAddress(answer.address)))return;
    return answers;
  }finally{signal.removeEventListener('abort',cancel);resolver.cancel();}
}
