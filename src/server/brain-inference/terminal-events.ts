import {StringDecoder} from 'node:string_decoder';
import {InferenceRequestStopped,modelCapacityFailure} from './provider-rejection.js';

/** Inspect complete SSE frames, never accounts or routes. Original stored bytes
 * stay on the host. Buffering prevents a split terminal error escaping before
 * it can be translated into a terminal result for the native reader. */
export class TerminalInferenceEvents {
 private decoder=new StringDecoder('utf8');
 private pending='';
 *write(bytes:Buffer):Generator<Buffer>{
  this.pending+=this.decoder.write(bytes);
  let boundary:RegExpExecArray|null;
  while((boundary=/\r?\n\r?\n/.exec(this.pending))){
   const frame=this.pending.slice(0,boundary.index+boundary[0].length);
   this.pending=this.pending.slice(frame.length);
   const data=frame.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
   let parsed:unknown;try{parsed=JSON.parse(data);}catch{/* Preserve comments and non-JSON events. */}
   const failure=modelCapacityFailure(parsed);
   if(failure)throw new InferenceRequestStopped(failure);
   yield Buffer.from(frame);
  }
  // Preserve non-SSE bytes supplied by legacy transports without buffering.
  if(this.pending&&!['data:','event:','id:','retry:',':','\r','\n'].some(prefix=>prefix.startsWith(this.pending)||this.pending.startsWith(prefix))){yield Buffer.from(this.pending);this.pending='';}
 }
 finish(){const tail=Buffer.from(this.pending+this.decoder.end());this.pending='';return tail;}
}
