/** Per-stream owner travels with every direct packet, including each resource
 * frame. Late bulk data from a closed tab cannot enter its replacement. */
export function encodeOwnedBrowserPacket(owner:string,bytes:Uint8Array){
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(owner)||!bytes.length||bytes.length>16384)throw Error('Browser owner packet');
 const value=new Uint8Array(36+bytes.length);value.set(new TextEncoder().encode(owner));value.set(bytes,36);return value;
}
export function decodeOwnedBrowserPacket(value:Uint8Array){
 if(value.length<=36||value.length>16420)throw Error('Browser owner packet');const owner=new TextDecoder('utf-8',{fatal:true}).decode(value.subarray(0,36));
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(owner))throw Error('Browser owner packet');return {owner,bytes:value.subarray(36)};
}
