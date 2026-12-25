import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {compareExpertNumbers,checkResultContract,resultContractSchema,type ResultContract} from '../src/shared/result-contract.js';

const contract:ResultContract={version:1,format:'json',allowExtraFields:false,fields:{
 subtotal:{type:'number',decimalPlaces:2},discount:{type:'number',decimalPlaces:2},shipping:{type:'number',expected:20},
 total:{type:'number',decimalPlaces:2},remaining:{type:'number',decimalPlaces:2},excluded:{type:'array'},checks:{type:'array'},
},equations:[
 {field:'subtotal',operator:'sum',operands:[120.8,198,100]},
 {field:'discount',operator:'percentage',operands:['subtotal',5],decimalPlaces:2},
 {field:'total',operator:'sum',operands:['subtotal',{field:'discount',coefficient:-1},'shipping']},
 {field:'remaining',operator:'subtract',operands:[420,'total']},
]};
const correct={subtotal:418.8,discount:20.94,shipping:20,total:417.86,remaining:2.14,excluded:['duplicate','pending'],checks:['人工说明仍须人工核对']};
it('checks the complete output and preserves non-JSON suffixes as failures',()=>{
 const original=JSON.stringify(correct)+'\n这些数据已经核对。';
 expect(checkResultContract(original,contract)).toMatchObject([{id:'json',status:'failed'}]);
 expect(original).toContain('这些数据已经核对。');
 expect(checkResultContract('```json\n{}\n```',{version:1,format:'json'})[0].status).toBe('failed');
 expect(checkResultContract('[]',{version:1,format:'json'})[0].status).toBe('passed');
});
it('rejects the observed wrong amount pattern and extra key despite valid JSON',()=>{
 const checks=checkResultContract(JSON.stringify({...correct,subtotal:379.6,discount:18.94,total:380.62,remaining:39.38,最终:'通过'}),contract);
 expect(checks.find(c=>c.id==='json')?.status).toBe('passed');
 expect(checks.filter(c=>c.status==='failed').map(c=>c.id)).toEqual(expect.arrayContaining(['keys','equation:0','equation:1','equation:2']));
 expect(checkResultContract(JSON.stringify(correct),contract).every(c=>c.status==='passed')).toBe(true);
});
it('uses exact decimal arithmetic with refunds and declared rounding, without floating epsilon acceptance',()=>{
 const c:ResultContract={version:1,format:'json',fields:{amount:{type:'number',decimalPlaces:2}},equations:[{field:'amount',operator:'sum',operands:[0.1,0.2,-0.05]}]};
 expect(checkResultContract('{"amount":0.25}',c).every(v=>v.status==='passed')).toBe(true);
 expect(checkResultContract('{"amount":0.25000000001}',c).filter(v=>v.status==='failed')).toHaveLength(2);
 const rounding:ResultContract={version:1,format:'json',equations:[{field:'amount',operator:'multiply',operands:[-1.005,1],decimalPlaces:2}]};
 expect(checkResultContract('{"amount":-1.01}',rounding).every(v=>v.status==='passed')).toBe(true);
});
it('refuses undeclared field semantics, unsafe keys and invalid equations',()=>{
 expect(resultContractSchema.safeParse({version:1,format:'json',allowExtraFields:false}).success).toBe(false);
 expect(resultContractSchema.safeParse(JSON.parse('{"version":1,"format":"json","fields":{"__proto__":{"type":"number"}}}')).success).toBe(false);
 const c:ResultContract={version:1,format:'json',equations:[{field:'total',operator:'sum',operands:['missing',1]}]};
 expect(checkResultContract('{"total":1}',c).at(-1)?.status).toBe('failed');
});

it('checks declared two-decimal strings without converting or silently accepting undeclared strings',()=>{
 const c:ResultContract={version:1,format:'json',allowExtraFields:false,fields:{
  goods_net:{type:'decimal-string',decimalPlaces:2},discount:{type:'decimal-string',decimalPlaces:2},shipping:{type:'decimal-string',decimalPlaces:2,expected:'20.00'},total:{type:'decimal-string',decimalPlaces:2},balance:{type:'decimal-string',decimalPlaces:2},excluded:{type:'array'},checks:{type:'array'},
 },equations:[{field:'goods_net',operator:'sum',operands:[389.7,159,-129.9]},{field:'discount',operator:'percentage',operands:['goods_net',5],decimalPlaces:2},{field:'total',operator:'sum',operands:['goods_net',{field:'discount',coefficient:-1},'shipping']},{field:'balance',operator:'subtract',operands:[420,'total']}]};
 const good={goods_net:'418.80',discount:'20.94',shipping:'20.00',total:'417.86',balance:'2.14',excluded:['duplicate B','pending E'],checks:['Declared equations are checked; prose is not automatically verified.']};
 expect(checkResultContract(JSON.stringify(good),c).every(v=>v.status==='passed')).toBe(true);
 const observedBad=readFileSync(new URL('./fixtures/result-contract/r18-incorrect-result.json',import.meta.url),'utf8');
 const observedGood=readFileSync(new URL('./fixtures/result-contract/r19-corrected-result.json',import.meta.url),'utf8');
 expect(checkResultContract(observedBad,c).filter(v=>v.status==='failed').map(v=>v.id)).toEqual(expect.arrayContaining(['keys','equation:0']));
 expect(checkResultContract(observedGood,c).every(v=>v.status==='passed')).toBe(true);
 const bad={...good,goods_net:'379.60',discount:'18.98',total:'380.62',balance:'39.38',最终:'合法JSON'};
 expect(checkResultContract(JSON.stringify(bad),c).filter(v=>v.status==='failed').map(v=>v.id)).toEqual(expect.arrayContaining(['keys','equation:0']));
 for(const invalid of ['418.8','4.188e2',418.8,'418.800',' 418.80','0x1a'])expect(checkResultContract(JSON.stringify({...good,goods_net:invalid}),c).some(v=>v.status==='failed')).toBe(true);
 expect(checkResultContract('{"total":"3.00"}',{version:1,format:'json',equations:[{field:'total',operator:'sum',operands:[1,2]}]}).at(-1)?.status).toBe('failed');
});

it('detects numeric disagreements at the same path and permits independently justified corrections',()=>{
 expect(compareExpertNumbers('{"totals":[167]}','{"totals":[142]}')).toMatchObject([{id:'expert-number:/totals/0',status:'failed'}]);
 expect(compareExpertNumbers('{"total":142}','{"total":167}',{version:1,format:'json',equations:[{field:'total',operator:'sum',operands:[142,25]}]})).toEqual([]);
 expect(compareExpertNumbers('{"total":142}','{"total":167}',{version:1,format:'json',fields:{total:{type:'number',expected:167}}})).toEqual([]);
 expect(compareExpertNumbers('{"total":142}','{"total":167}',{version:1,format:'json'})).toHaveLength(1);
 expect(compareExpertNumbers('A report without a numeric schema','167 tokens')).toEqual([]);
});
