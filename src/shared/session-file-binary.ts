/** One bounded WS message: uint32 header length, UTF-8 JSON header, raw bytes.
 * The caller validates the header and authorizes every operation as usual. */
const HEADER_BYTES=4096,BODY_BYTES=1048576;
export function encodeFileBinary(header:unknown,body:Uint8Array):Uint8Array<ArrayBuffer> {
 const encoded=new TextEncoder().encode(JSON.stringify(header));
 if(!encoded.length||encoded.length>HEADER_BYTES||!body.length||body.length>BODY_BYTES)throw Error('Invalid binary file frame');
 const frame=new Uint8Array(4+encoded.length+body.length);
 new DataView(frame.buffer).setUint32(0,encoded.length);frame.set(encoded,4);frame.set(body,4+encoded.length);return frame;
}
export function decodeFileBinary(frame:Uint8Array):{header:unknown;bytes:Uint8Array} {
 if(frame.length<6||frame.length>4+HEADER_BYTES+BODY_BYTES)throw Error('Invalid binary file frame');
 const size=new DataView(frame.buffer,frame.byteOffset,frame.byteLength).getUint32(0),body=frame.subarray(4+size);
 if(!size||size>HEADER_BYTES||4+size>=frame.length||body.length>BODY_BYTES)throw Error('Invalid binary file frame');
 return {header:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(frame.subarray(4,4+size))),bytes:body};
}
