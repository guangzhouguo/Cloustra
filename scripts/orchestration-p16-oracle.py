"""Independent catalog oracle, outside model-visible immutable regression tests."""
import json,pathlib,random,subprocess,sys,urllib.parse
root=pathlib.Path(sys.argv[1]).resolve();manifest=json.loads((root/'manifest.private.json').read_text());job=json.loads((root/'final.private.json').read_text());work=root/'product/workspaces'/job['id']/'workspaces/main'
rng=random.Random(160016);cases=[]
for _ in range(220):
 items=[{'id':rng.choice(['A','a','b','c','10','2','Z']),'n':i} for i in range(rng.randrange(0,35))]
 page=rng.randrange(1,12);size=rng.choice([1,2,3,7,10,101,150]);normalized=min(size,100);path='/catalog?tag=one&tag=two&page=99&page=100&size=4&q=a%20b#rows';pages=(len(items)+normalized-1)//normalized
 order=sorted(items,key=lambda x:x['id']);expected={'items':order[(page-1)*normalized:page*normalized],'page':page,'size':normalized,'total':len(items),'pages':pages,'nextPage':page+1 if page<pages else None,'previousPage':page-1 if page>1 and page<=pages+1 else None}
 cases.append({'items':items,'options':{'page':str(page) if rng.randrange(2) else page,'size':str(size) if rng.randrange(2) else size,'path':path},'expected':expected})
for x in [0,-1,1.5,' 2','2x','1e2','',True,None]:cases.append({'items':[{'id':'a'}],'options':{'page':x},'error':'RangeError'})
cases.append({'items':None,'options':{},'error':'TypeError'})
js="""import {listCatalog} from './src/catalog.mjs';let input='';for await(const chunk of process.stdin)input+=chunk;const cases=JSON.parse(input);console.log(JSON.stringify(cases.map(c=>{const before=JSON.stringify(c.items);try{const value=listCatalog(c.items,c.options);return {value,unchanged:before===JSON.stringify(c.items)};}catch(e){return {error:e.name};}})));"""
read_files=job['preview']['contract']['readFiles'];q=json.dumps
profile='(version 1)(allow default)(deny network*)(deny signal)(allow signal (target self))(deny file-write*)(deny file-read* (subpath "/Users") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/Volumes") (subpath "/Network") (subpath "/opt"))(allow file-read-metadata)(allow file-read* '+f'(literal {q(str(work))}) '+' '.join(f'(literal {q(str(work/f))})' for f in read_files)+')(deny process-fork)(deny process-exec)(allow process-exec (literal "/usr/local/bin/node"))'
p=subprocess.run(['/usr/bin/sandbox-exec','-p',profile,'/usr/local/bin/node','--input-type=module','-e',js],input=json.dumps(cases),cwd=work,env={'PATH':'/usr/bin:/bin','HOME':'/nonexistent'},capture_output=True,text=True,timeout=15)
outputs=json.loads(p.stdout) if p.returncode==0 else [];failures=[]
for i,c in enumerate(cases):
 if i>=len(outputs):failures.append(i);continue
 o=outputs[i]
 if 'error' in c:
  if o!={'error':c['error']}:failures.append(i)
  continue
 v=o.get('value',{});e=c['expected'];ok=o.get('unchanged') and {k:v.get(k) for k in ['items','page','size','total','pages']}=={k:e[k] for k in ['items','page','size','total','pages']}
 for key in ['next','previous']:
  want=e[key+'Page'];link=v.get(key)
  if want is None:ok=ok and link is None
  elif not isinstance(link,str):ok=False
  else:
   u=urllib.parse.urlsplit(link);pairs=urllib.parse.parse_qs(u.query,keep_blank_values=True);ok=ok and link.startswith('/catalog?') and u.path=='/catalog' and u.fragment=='rows' and pairs=={'tag':['one','two'],'page':[str(want)],'size':[str(e['size'])],'q':['a b']}
 if not ok:failures.append(i)
result={'seed':160016,'caseCount':len(cases),'passed':not failures and p.returncode==0,'failures':failures,'exitCode':p.returncode,'stderr':p.stderr,'cases':cases,'outputs':outputs}
(root/'independent-oracle.private.json').write_text(json.dumps(result,indent=2)+'\n');(root/'independent-oracle.private.json').chmod(0o600)
print(json.dumps({k:v for k,v in result.items() if k not in ['cases','outputs']}));sys.exit(0 if result['passed'] else 1)
