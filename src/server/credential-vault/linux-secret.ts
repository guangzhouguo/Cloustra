import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';

// Use libsecret's default collection, without UNLOCK or any file fallback. The
// system helper gets only a static program in argv. Data and replies use pipes.
// A locked collection, duplicate match, corrupt item or DBus failure must never
// look like a missing key (which could cause callers to replace an existing key).
const helper = String.raw`
import sys, json, hashlib
try:
    import gi
    gi.require_version("Secret", "1")
    from gi.repository import Secret
except (ImportError, ValueError):
    sys.exit(10)

req = json.load(sys.stdin)
action = req["action"]
schema = Secret.Schema.new("io.cloustra.DesktopCredential.v1", Secret.SchemaFlags.NONE, {
    "scope": Secret.SchemaAttributeType.STRING, "ref": Secret.SchemaAttributeType.STRING
})
service = Secret.Service.get_sync(Secret.ServiceFlags.OPEN_SESSION)
collection = Secret.Collection.for_alias_sync(service, Secret.COLLECTION_DEFAULT, Secret.CollectionFlags.NONE)
if not collection:
    sys.exit(11)
if collection.get_locked():
    sys.exit(12)

if action == "probe":
    sys.exit(0)

attrs = {"scope": req["scope"]}
if action != "list":
    attrs["ref"] = req["ref"]
flags = Secret.SearchFlags.ALL
if action in ("list", "read"):
    flags |= Secret.SearchFlags.LOAD_SECRETS
items = collection.search_sync(schema, attrs, flags)
if any(item.get_locked() for item in items):
    sys.exit(12)
if len(items) > 100 or (action != "list" and len(items) > 1):
    sys.exit(13)

def text(item):
    value = item.get_secret()
    if not value or not value.get_text():
        sys.exit(13)
    return value.get_text()

if action == "list":
    summaries = []
    for item in items:
        record = json.loads(text(item))
        del record["password"]
        if hashlib.sha256(record["id"].encode()).hexdigest() != item.get_attributes().get("ref"):
            sys.exit(13)
        summaries.append(record)
    json.dump(summaries, sys.stdout, ensure_ascii=False)
elif action == "read":
    if not items:
        sys.exit(20)
    sys.stdout.write(text(items[0]))
elif action == "remove":
    if items and not items[0].delete_sync():
        sys.exit(13)
elif action in ("write", "create", "replace"):
    if (action == "create" and items) or (action == "replace" and not items):
        sys.exit(13)
    value = Secret.Value.new(req["value"], -1, "text/plain")
    if items:
        if not items[0].set_secret_sync(value):
            sys.exit(13)
    else:
        if len(collection.search_sync(schema, {"scope": req["scope"]}, Secret.SearchFlags.ALL)) >= 100:
            sys.exit(14)
        if not Secret.Item.create_sync(collection, schema, attrs, "Cloustra", value, Secret.ItemCreateFlags.NONE if action == "create" else Secret.ItemCreateFlags.REPLACE):
            sys.exit(13)
else:
    sys.exit(13)
`;

function digest(value:string) {
 return createHash('sha256').update(value).digest('hex');
}

export class LinuxSecretError extends Error {
 constructor(code?:number|null) {
  super(code===10 ? 'Linux 缺少 Python 3、PyGObject 或 libsecret 绑定，请在本机补齐后重试。'
   :code===11 ? '未找到默认的 Linux 密钥环，请在当前桌面会话中启用 Secret Service。'
   :code===12 ? 'Linux 密钥环已锁定，请在这台主机上解锁后重试。'
   :code===14 ? '此类凭据已达 100 条，请先清理不再使用的凭据。'
   :'无法访问 Linux 密钥环，请检查当前桌面的 Secret Service 和密钥环状态。');
 }
}

type Action = 'read'|'write'|'remove'|'list'|'probe'|'create'|'replace';

/** Only opaque digests are stored as searchable attributes. In particular a
 * model wrapping key cannot be addressed by the delegated credential catalog.
 * No cache: every operation rechecks the system keyring's lock state. */
export class LinuxSecretStore {
 private readonly scope:string;
 constructor(dataDir:string,private readonly kind:'host'|'model'|'mail') {
  this.scope=digest(JSON.stringify(['cloustra',kind,resolve(dataDir)]));
 }
 read(id:string) {return this.execute('read',id);}
 async available(){try{await this.execute('probe');return true;}catch{return false;}}
 async write(id:string,value:string,action:'write'|'create'|'replace'='write') {
  if(!value||value.includes('\0')||Buffer.byteLength(value)>65536)throw new LinuxSecretError();
  await this.execute(action,id,value);
 }
 async remove(id:string) {await this.execute('remove',id);}
 async summaries():Promise<unknown> {
  if(this.kind!=='host')throw new LinuxSecretError();
  const result=await this.execute('list');
  try{return JSON.parse(result!);}catch{throw new LinuxSecretError();}
 }
 private async execute(action:Action,id?:string,value?:string):Promise<string|null> {
  if(process.platform!=='linux'||(action!=='list'&&action!=='probe'&&!id))throw new LinuxSecretError();
  const env:NodeJS.ProcessEnv={PATH:'/usr/bin:/bin',LANG:'C.UTF-8'};
  for(const key of ['HOME','DBUS_SESSION_BUS_ADDRESS','XDG_RUNTIME_DIR'])if(process.env[key])env[key]=process.env[key];
  // Without a desktop bus, fail closed instead of triggering autolaunch.
  if(!env.DBUS_SESSION_BUS_ADDRESS&&!env.XDG_RUNTIME_DIR)throw new LinuxSecretError();
  const input=Buffer.from(JSON.stringify({action,scope:this.scope,ref:id?digest(id):undefined,value}));
  const chunks:Buffer[]=[];
  try {
   const exit=await new Promise<number|null>((done,fail)=>{
    const child=spawn('/usr/bin/python3',['-I','-B','-c',helper],{env,stdio:['pipe','pipe','ignore'],timeout:8000});
    const limit=action==='list'?512*1024:65536;
    let size=0;
    child.stdin.on('error',()=>{});
    child.stdin.end(input,()=>input.fill(0));
    child.stdout.on('data',(chunk:Buffer)=>{
     size+=chunk.length;
     if(size>limit){chunk.fill(0);child.kill();return;}
     chunks.push(chunk);
    });
    child.once('error',()=>fail(new LinuxSecretError(10)));
    child.once('close',code=>done(size>limit?null:code));
   });
   if(exit===20&&action==='read')return null;
   if(exit!==0)throw new LinuxSecretError(exit);
   const reply=Buffer.concat(chunks);
   try{
    if(action==='read'&&!reply.length)throw new LinuxSecretError();
    return reply.toString('utf8');
   }finally{reply.fill(0);}
  }finally{
   input.fill(0);
   for(const chunk of chunks)chunk.fill(0);
  }
 }
}
