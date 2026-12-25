"""Independent integer arithmetic oracle; observes final isolated code, never edits it."""
import json, pathlib, random, re, subprocess, sys
root=pathlib.Path(sys.argv[1]).resolve();manifest=json.loads((root/'manifest.private.json').read_text()) if (root/'manifest.private.json').exists() else {'contract':json.loads((root/'contract.json').read_text())};contract=manifest['contract'];work=pathlib.Path(contract['workspaceRoot'])/'workspaces/main'
rng=random.Random(130013);cases=[]
for _ in range(200):
 lines=[{'unitCents':rng.randint(0,50000),'quantity':rng.randint(0,20)} for _ in range(rng.randint(0,8))];d=rng.randint(0,10000);t=rng.randint(0,10000)
 subtotal=sum(x['unitCents']*x['quantity'] for x in lines);discounted=subtotal-(subtotal*d+5000)//10000;tax=(discounted*t+5000)//10000
 cases.append({'args':[lines,d,t],'want':{'subtotalCents':subtotal,'discountedCents':discounted,'taxCents':tax,'totalCents':discounted+tax}})
for args in [[[], -1,0],[[],0,10001],[[{'unitCents':-1,'quantity':1}],0,0],[[{'unitCents':1,'quantity':0.5}],0,0],[[{'unitCents':9007199254740991,'quantity':2}],0,0]]:cases.append({'args':args,'error':True})
target=next(p for p in contract['main']['writeFiles'] if p.endswith(('invoice.mjs','slug.mjs')))
function='invoice'
if target.endswith('slug.mjs'):
 function='slug';cases=[]
 alphabet='aAbBcC019 _-/!? .'+chr(20013)+chr(25991)
 for _ in range(200):
  text=''.join(rng.choice(alphabet) for _ in range(rng.randint(0,100)))
  cases.append({'args':[text],'want':re.sub('[^a-z0-9]+','-',text.lower()).strip('-')})
 for value in [None,42,{},[],True]:cases.append({'args':[value],'error':True})
js="""const fn=(await import(process.argv[1]))[process.argv[3]];const cases=JSON.parse(process.argv[2]);console.log(JSON.stringify(cases.map(c=>{try{return {value:fn(...c.args)}}catch{return {error:true}}})));"""
q=json.dumps
profile='(version 1)(allow default)(deny network*)(deny signal)(allow signal (target self))(deny file-write*)(deny file-read* (subpath "/Users") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/Volumes") (subpath "/Network") (subpath "/opt"))(allow file-read-metadata)(allow file-read* '+f'(literal {q(str(work))}) '+' '.join(f'(literal {q(str(work/f))})' for f in contract['readFiles'])+')(deny process-fork)(deny process-exec)(allow process-exec (literal "/usr/local/bin/node"))'
p=subprocess.run(['/usr/bin/sandbox-exec','-p',profile,'/usr/local/bin/node','--input-type=module','-e',js,(work/target).as_uri(),json.dumps(cases,separators=(',',':')),function],cwd=work,env={'PATH':'/usr/bin:/bin','HOME':'/nonexistent'},capture_output=True,text=True,timeout=15)
outputs=json.loads(p.stdout) if p.returncode==0 else []
failures=[i for i,c in enumerate(cases) if i>=len(outputs) or (outputs[i]!={'error':True} if c.get('error') else outputs[i]!={'value':c['want']})]
result={'seed':130013,'caseCount':len(cases),'passed':not failures and p.returncode==0,'failures':failures,'exitCode':p.returncode,'stderr':p.stderr,'cases':cases,'outputs':outputs}
path=root/'independent-oracle.private.json';path.write_text(json.dumps(result,indent=2)+'\n');path.chmod(0o600);print(json.dumps({k:v for k,v in result.items() if k not in ['cases','outputs']}));sys.exit(0 if result['passed'] else 1)
