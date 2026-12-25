import {expect,it} from 'vitest';
import {TerminalInferenceEvents} from '../src/server/brain-inference/terminal-events';

it('preserves UTF-8 and original SSE bytes across every byte boundary',()=>{
 const bytes=Buffer.from(': keepalive\r\n\r\nid: 3\r\nevent: response.output_text.delta\r\ndata: {"type":"response.output_text.delta",\r\ndata: "delta":"你好🙂"}\r\n\r\ndata: [DONE]\n\n');
 const parser=new TerminalInferenceEvents(),out:Buffer[]=[];
 for(const byte of bytes)out.push(...parser.write(Buffer.from([byte])));
 out.push(parser.finish());expect(Buffer.concat(out)).toEqual(bytes);
});
it.each(['server_is_overloaded','policy_capacity_unavailable'])('stops top-level capacity code %s without forwarding its frame',code=>{
 const parser=new TerminalInferenceEvents();expect(()=>[...parser.write(Buffer.from('data: '+JSON.stringify({type:'error',code})+'\n\n'))]).toThrow('繁忙');
});
it('preserves quota and content errors and ordinary content mentioning capacity',()=>{
 const bytes=Buffer.from('data: {"type":"error","error":{"code":"insufficient_quota"}}\n\ndata: {"type":"response.output_text.delta","delta":"server_is_overloaded"}\n\n');
 const parser=new TerminalInferenceEvents();expect(Buffer.concat([...parser.write(bytes),parser.finish()])).toEqual(bytes);
});
