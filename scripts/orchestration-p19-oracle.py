"""Independent fixed-seed Python expectations for the two actual catalog modules.
Native immutable Node contracts separately cover descriptors/prototypes/budget traps.
This oracle does not read model explanations or reported success.
"""
import hashlib,json,random,subprocess,sys
from pathlib import Path
root=Path(sys.argv[1]).resolve(); rng=random.Random(190019)
cases=[];expected=[]
for i in range(96):
 cap=rng.randint(1,32); count=rng.randint(0,cap); existing=[{'id':f'old{n}','digest':'a'*64} for n in range(count)]
 incoming=[]
 for n in range(rng.randint(1,8)):
  key=f'old{rng.randrange(count)}' if count and rng.random()<.25 else f'new{n}'
  incoming.append({'id':key,'digest':('b' if rng.random()<.15 else 'a')*64})
 try:
  if len({r['id'] for r in incoming})!=len(incoming): result={'error':'CODE_CATALOG_INVALID'}
  elif any(r['id'] in {x['id'] for x in existing} and r['digest']!='a'*64 for r in incoming):result={'error':'CODE_CATALOG_CONFLICT'}
  else:
   ids={r['id'] for r in existing};new=[r.copy() for r in incoming if r['id'] not in ids]; reused=[r['id'] for r in incoming if r['id'] in ids]
   result={'error':'CODE_CATALOG_FULL'} if len(existing)+len(new)>cap else {'value':{'insert':new,'reused':reused,'total':len(existing)+len(new)}}
 except Exception:raise
 cases.append({'kind':'plan','args':[existing,incoming,cap]});expected.append(result)
for i in range(48):
 value={'z':[rng.randint(-100000,100000),None,True,False,'中😀\n\\'], 'a':{'b':i,'a':str(i)},'empty':[]}
 encoded=json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'))
 cases.append({'kind':'canonical','value':value});expected.append({'value':[encoded,hashlib.sha256(encoded.encode()).hexdigest()]})
code=r'''import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';
const p=await import(pathToFileURL(process.argv[1]+'/src/server/orchestration/catalog-plan.ts'));
const c=await import(pathToFileURL(process.argv[1]+'/src/server/orchestration/catalog-canonical.ts'));
console.log(JSON.stringify(JSON.parse(readFileSync(0,'utf8')).map(v=>{try{return {value:v.kind==='plan'?p.planCatalogAppend(...v.args):[c.catalogCanonicalJson(v.value),c.catalogValueHash(v.value)]};}catch(e){return {error:e.code??e.message};}})));'''
p=subprocess.run(['node','--input-type=module','-e',code,str(root)],input=json.dumps(cases),text=True,capture_output=True,timeout=30)
if p.returncode:print(json.dumps({'passed':False,'stderr':p.stderr}));sys.exit(1)
actual=json.loads(p.stdout);failed=[{'index':i,'case':v,'expected':e,'actual':a} for i,(v,e,a) in enumerate(zip(cases,expected,actual)) if e!=a]
result={'version':1,'seed':190019,'cases':len(cases),'passed':len(actual)==len(expected) and not failed,'failures':failed,'vectorsSha256':hashlib.sha256(json.dumps(cases,sort_keys=True).encode()).hexdigest(),'source':str(root),'moduleHashes':{n:hashlib.sha256((root/f'src/server/orchestration/{n}.ts').read_bytes()).hexdigest() for n in ['catalog-plan','catalog-canonical']}}
print(json.dumps(result,ensure_ascii=False));sys.exit(0 if result['passed'] else 1)
