"""Independent Python expectations; exercises actual TypeScript modules via Node."""
import argparse,itertools,json,pathlib,subprocess
p=argparse.ArgumentParser();p.add_argument('--root',required=True);p.add_argument('--out',required=True);a=p.parse_args()
root=pathlib.Path(a.root).resolve();vectors=[]
criteria=[{'id':x,'label':x,'required':True} for x in ['correctness','compatibility','evidence']]
policy={'version':1,'criteria':criteria};h='a'*64
for optional in [False,True]:
 pol=json.loads(json.dumps(policy));pol['criteria'][-1]['required']=not optional
 for statuses in itertools.product(['pass','fail','unknown'],repeat=3):
  ratings=[{'criterionId':c['id'],'status':s,'reason':'Observed source or host receipt','evidence':[] if s=='unknown' else [{'kind':'test','receiptKey':'test:worker:1'}]} for c,s in zip(criteria,statuses)]
  assessment={'publicationHash':h,'ratings':list(reversed(ratings))}
  for decision in ['accept','reject','other']:
   error=None
   if decision not in ['accept','reject']:error='CODE_ASSESSMENT_DECISION'
   elif decision=='accept' and any(c['required'] and s!='pass' for c,s in zip(pol['criteria'],statuses)):error='CODE_ASSESSMENT_INCOMPLETE'
   elif decision=='reject' and all(s=='pass' for s in statuses):error='CODE_ASSESSMENT_DECISION'
   expected={'error':error} if error else {'value':{'publicationHash':h,'ratings':ratings}}
   vectors.append({'kind':'assessment','args':[pol,assessment,decision],'expected':expected})
# Expected summary from independent count accumulation, with nonuniform criterion sets.
for n in range(17):
 records=[{'decision':'accept' if i%3==0 else 'reject','ratings':[{'criterionId':c['id'],'status':['pass','fail','unknown'][(i+j)%3]} for j,c in enumerate(criteria[:1+i%3])]} for i in range(n)]
 counts={}
 for r in records:
  for v in r['ratings']:
   counts.setdefault(v['criterionId'],dict(id=v['criterionId'],**dict.fromkeys(['pass','fail','unknown'],0)))[v['status']]+=1
 expected={'reviews':n,'accepted':sum(r['decision']=='accept' for r in records),'rejected':sum(r['decision']=='reject' for r in records),'criteria':[counts[k] for k in sorted(counts)]}
 vectors.append({'kind':'summary','args':[records],'expected':{'value':expected}})
for n in range(17):
 records=[dict(id='review'+str(i),taskId='task'+str(i%3),source='main-model',attempt=1+i%16,decision='accept' if i%2 else 'reject',publicationHash=h,assessment={'ratings':[dict(criterionId='compatibility',status=['pass','fail','unknown'][i%3],reason=' Signature reviewed ')]},private='must not leak') for i in range(n)]
 for task in ['task0','task1','task2','absent']:
  matches=[r for r in records if r['taskId']==task]
  if matches:
   r=matches[-1];expected={k:r[k] for k in ['source','attempt','decision','publicationHash']};expected['reviewId']=r['id'];expected['ratings']=[dict(criterionId='compatibility',status=r['assessment']['ratings'][0]['status'],reason='Signature reviewed')]
  else:expected=None
  vectors.append({'kind':'feedback','args':[records,task],'expected':{'value':expected}})
js="""import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';
const root=process.argv[1],p=root+'/src/server/orchestration/';
const {validateCodeAssessment}=await import(pathToFileURL(p+'code-assessment-criteria.ts'));
const {summarizeCodeAssessments}=await import(pathToFileURL(p+'code-assessment-summary.ts'));
const {codeAssessmentFeedback}=await import(pathToFileURL(p+'code-assessment-feedback.ts'));
const f={assessment:validateCodeAssessment,summary:summarizeCodeAssessments,feedback:codeAssessmentFeedback};
console.log(JSON.stringify(JSON.parse(readFileSync(0,'utf8')).map(v=>{try{return {value:f[v.kind](...v.args)}}catch(e){return {error:e.code??String(e)}}})));"""
r=subprocess.run(['node','--input-type=module','-e',js,str(root)],input=json.dumps(vectors),text=True,capture_output=True,timeout=45,check=True)
results=json.loads(r.stdout);rows=[dict(index=i,**v,actual=res,passed=res==v['expected']) for i,(v,res) in enumerate(zip(vectors,results))]
assert len(results)==len(vectors)
out={'oracle':'independent Python semantic expectations, not host provenance validation','vectors':len(rows),'passed':sum(x['passed'] for x in rows),'rows':rows,'nodeStderr':r.stderr}
path=pathlib.Path(a.out);path.parent.mkdir(parents=True,exist_ok=True);path.write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n');path.chmod(0o600)
print(json.dumps({k:out[k] for k in ['vectors','passed']}));assert out['passed']==out['vectors']
