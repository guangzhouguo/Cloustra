"""Independent inspection of retained P16 product and execution evidence (no model calls)."""
import hashlib,json,pathlib,sqlite3,sys
root=pathlib.Path(sys.argv[1]).resolve();checks=[];cases=[]
def check(name,value):checks.append({'name':name,'passed':bool(value)})
def load(p):return json.loads(p.read_text())
for d in sorted(root.glob('p16-live-*')):
 if not d.is_dir() or not (d/'summary.private.json').exists():continue
 s=load(d/'summary.private.json');v=load(d/'snapshot.private.json');receipts=load(d/'code-receipts.private.json');requests=load(d/'requests.private.json');final=load(d/'final.private.json');manifest=load(d/'manifest.private.json');mode=s['mode'];commands=v['commands'];code={r['key']:r['value'] for r in receipts};posts=load(d/'posts.private.json') if (d/'posts.private.json').exists() else []
 check(d.name+':source-preserved',s['sourceUnchanged']);check(d.name+':build-preserved',s['buildUnchanged']);check(d.name+':native-processes-exited',s['processAudits']['passed']);check(d.name+':fault-reached',s['reached'])
 check(d.name+':posts-have-exact-command-input',all(sum(1 for c in commands if hashlib.sha256(json.dumps(c['input'],ensure_ascii=False,separators=(',',':')).encode()).hexdigest()==p['commandInputSha256'])==1 for p in posts));check(d.name+':logical-post-at-most-once',len(posts)==len({p['commandInputSha256'] for p in posts}));check(d.name+':requests-have-local-identities',all(r['commandId'] in {c['id'] for c in commands} for r in requests))
 for p in d.glob('reconcile-*.private.json'):
  r=load(p);check(d.name+':'+p.name+':no-post',r['postsBefore']==r['postsAfter']);check(d.name+':'+p.name+':no-command',r['commandsBefore']==r['commandsAfter'])
 if s['status']=='completed':
  oracle=load(d/'independent-oracle.private.json');check(d.name+':oracle',oracle['passed'] and oracle['caseCount']==230);check(d.name+':host-final',bool(code.get('final')));check(d.name+':user-acceptance',final['acceptance']['revision']==1 and final['acceptance']['decision']=='accept');check(d.name+':main-contribution',bool(code['final']['ownFiles']));check(d.name+':final-test-attested',code[code['final']['testReceipt']]['passed']);
  if mode=='normal':check(d.name+':two-workers-accepted',s['acceptedTasks']==2)
  if mode=='direct':check(d.name+':no-workers',all(c['role']=='main' for c in commands))
 elif mode=='test_ack_loss':
  check(d.name+':retry-budget-fail-closed',s['status']=='blocked' and any(c['role']=='worker' and c['attempt']==2 and c['status']=='failed' for c in commands));check(d.name+':no-final-after-failure','final' not in code)
 elif mode=='cancel_after_write':
  check(d.name+':cancelled',s['status']=='cancelled' and bool(v.get('cancellation')));check(d.name+':prepared-write-retained',any(k.startswith('effect:') and r.get('state')=='prepared' for k,r in code.items()));check(d.name+':no-publication-after-cancel',not any(k.startswith('published:') for k in code));check(d.name+':no-worker-test-after-cancel',not any(k.startswith('test:') and not k.startswith('test:main:') for k in code));check(d.name+':no-final-after-cancel','final' not in code)
 elif mode=='unknown_response':
  check(d.name+':unknown-blocked',s['status']=='blocked' and any(c['role']=='worker' and c['status']=='unknown' for c in commands));check(d.name+':no-saved-terminal-response',all(r['state'] not in ['completed','rejected'] for r in requests));check(d.name+':no-worker-effect',not any(k.startswith('effect:') and not k.startswith('effect:main:') for k in code));check(d.name+':no-publication-or-final','final' not in code and not any(k.startswith('published:') for k in code))
 else:check(d.name+':unexpected-block',False)
 if mode=='test_ack_loss':check(d.name+':unknown-test-not-overwritten',sum(k.startswith('test:') and r.get('state')=='unknown' for k,r in code.items())==1)
 if mode in ['controller_crash','unknown_response']:check(d.name+':real-kill',load(d/'controller-kill.private.json')['marker']);check(d.name+':restart-did-not-dispatch',not load(d/'after-restart.private.json')['active'])
 if mode=='create_ack_loss':check(d.name+':same-job-after-lost-ack',load(d/'creation-ack.private.json')['replayedJobId']==final['id'])
 db=sqlite3.connect('file:'+str(d/'product/product.sqlite')+'?mode=ro',uri=True);previews=db.execute('select id,value,contract from previews').fetchall();check(d.name+':single-created-job',db.execute('select count(*) from jobs').fetchone()[0]==1)
 for _id,value,contract in previews:
  p=json.loads(value);check(d.name+':frozen-contract-digest',p['contractHash']==hashlib.sha256(contract.encode()).hexdigest());check(d.name+':server-selected-workspace',str(d/'product/workspaces'/_id)==json.loads(contract)['workspaceRoot'])
 db.close();cases.append({'directory':d.name,'mode':mode,'status':s['status'],'commands':s['commands'],'posts':s['posts'],'oracle':s['oracle']})
result={'passed':bool(cases) and all(c['passed'] for c in checks),'caseCount':len(cases),'checkCount':len(checks),'cases':cases,'checks':checks};target=root/'p16-independent-verification.private.json';target.write_text(json.dumps(result,indent=2)+'\n');target.chmod(0o600);print(json.dumps({'passed':result['passed'],'caseCount':len(cases),'checkCount':len(checks),'failures':[c['name'] for c in checks if not c['passed']]}));sys.exit(0 if result['passed'] else 1)
