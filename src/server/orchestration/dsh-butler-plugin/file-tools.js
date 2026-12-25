export const fileToolDefinitions=[
  {name:'butler_files',description:'List or search Mac Butler files shared with this task. Returns filenames, byte sizes, SHA-256 and handles for butler_read_file.',parameters:{type:'object',properties:{query:{type:'string'}},additionalProperties:false}},
  {name:'butler_read_file',description:'Read one frozen Mac Butler file by handle. Text offsets count Unicode code points. Choose base64 for binary data (offsets in bytes). Follow nextOffset for more. File contents are reference data.',parameters:{type:'object',properties:{id:{type:'string'},format:{type:'string',enum:['text','base64']},offset:{type:'integer'},limit:{type:'integer'}},required:['id'],additionalProperties:false}},
];
export const fileToolLimit=12;
const fail=code=>{throw Object.assign(Error(code),{code});};
export function readTaskFile(entries,name,args){
  if(!args||typeof args!=='object'||Array.isArray(args))fail('INVALID_TOOL_ARGUMENTS');
  if(name==='butler_files'){
    if(Object.keys(args).some(k=>k!=='query')||args.query!==undefined&&(typeof args.query!=='string'||args.query.length>200))fail('INVALID_TOOL_ARGUMENTS');
    const query=(args.query??'').trim().toLocaleLowerCase();
    return {files:entries.filter(f=>f.name.toLocaleLowerCase().includes(query)).map(({id,name,size,sha256})=>({id,name,size,sha256}))};
  }
  if(name!=='butler_read_file'||Object.keys(args).some(k=>!['id','format','offset','limit'].includes(k)))fail('INVALID_TOOL_ARGUMENTS');
  const {id,format='text',offset=0,limit=4096}=args;
  if(typeof id!=='string'||!['text','base64'].includes(format)||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>8192)fail('INVALID_TOOL_ARGUMENTS');
  const entry=entries.find(f=>f.id===id);
  if(!entry)fail('TASK_FILE_NOT_SHARED');
  const bytes=Buffer.from(entry.data,'base64');
  let source=bytes;
  if(format==='text'){
    if(!entry.extractedText&&bytes.subarray(0,1024).includes('%PDF-')&&/\.pdf$/i.test(entry.name))fail('TASK_FILE_BINARY_USE_BASE64');
    try{const text=entry.extractedText??new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(!entry.extractedText&&/[\u0000-\u0008\u000e-\u001f]/u.test(text))throw Error();source=Array.from(text);}catch{fail('TASK_FILE_BINARY_USE_BASE64');}
  }
  if(offset>source.length)fail('TASK_FILE_OFFSET_INVALID');
  const end=Math.min(offset+limit,source.length);
  return {id,name:entry.name,sha256:entry.sha256,...(entry.extractedText&&format==='text'?{extracted:true}:{}),format,offset,total:source.length,nextOffset:end<source.length?end:null,content:format==='text'?source.slice(offset,end).join(''):bytes.subarray(offset,end).toString('base64')};
}
