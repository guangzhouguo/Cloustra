import {z} from 'zod';

const fieldName=z.string().trim().min(1).max(128).refine(v=>!['__proto__','constructor','prototype'].includes(v)&&!/[\u0000-\u001f]/.test(v),'Invalid field name');
const scalar=z.union([z.string().max(2000),z.number().finite().min(-1e12).max(1e12),z.boolean(),z.null()]);
const field=z.object({type:z.enum(['string','decimal-string','number','boolean','array','object','null']),required:z.boolean().optional(),decimalPlaces:z.number().int().min(0).max(6).optional(),expected:scalar.optional()}).strict().refine(v=>v.decimalPlaces===undefined||['number','decimal-string'].includes(v.type),'Precision requires a numeric field');
const operand=z.union([fieldName,z.number().finite().min(-1e12).max(1e12),z.object({field:fieldName,coefficient:z.number().finite().min(-1e6).max(1e6)}).strict()]);
/** Explicit user/profile requirements. Never inferred from prose or an agent report. */
export const resultContractSchema=z.object({
 version:z.literal(1),format:z.literal('json'),fields:z.preprocess((value,ctx)=>{
  if(value&&typeof value==='object')for(const key of Object.keys(value))if(!fieldName.safeParse(key).success)ctx.addIssue({code:'custom',message:'Invalid field name',path:[key]});
  return value;
 },z.record(fieldName,field).refine(v=>Object.keys(v).length<=64)).optional(),
 allowExtraFields:z.boolean().optional(),
 equations:z.array(z.object({field:fieldName,operator:z.enum(['sum','subtract','multiply','percentage']),operands:z.array(operand).min(1).max(32),decimalPlaces:z.number().int().min(0).max(6).optional()}).strict().refine(v=>v.operator!=='percentage'||v.operands.length===2,'Percentage needs an amount and a percent')).max(32).optional(),
}).strict().refine(v=>v.allowExtraFields!==false||v.fields!==undefined,'Declare fields before forbidding extra fields');
export type ResultContract=z.infer<typeof resultContractSchema>;
export interface ResultContractCheck {id:string;label:string;status:'passed'|'failed';message:string}
type Rational={n:bigint;d:bigint};
function decimal(value:unknown,allowString=false):Rational {
 if(allowString&&typeof value==='string'){
  if(value.length>40||!/^[-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))throw Error('金额字符串必须使用普通十进制格式');
 }else if(typeof value!=='number')throw Error('数值类型不符；金额字符串须显式声明');
 if(!Number.isFinite(Number(value))||Math.abs(Number(value))>1e12)throw Error('数值缺失、类型不符或超出支持范围');
 const m=String(value).match(/^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i);if(!m)throw Error('无法读取十进制数值');
 const fraction=m[3]??'',scale=fraction.length-Number(m[4]??0);if(scale>12||scale< -12)throw Error('数值精度超出支持范围');
 const n=BigInt((m[1]||'')+m[2]+fraction);
 return scale>=0?{n,d:10n**BigInt(scale)}:{n:n*10n**BigInt(-scale),d:1n};
}
const add=(a:Rational,b:Rational):Rational=>({n:a.n*b.d+b.n*a.d,d:a.d*b.d});
const multiply=(a:Rational,b:Rational):Rational=>({n:a.n*b.n,d:a.d*b.d});
function rounded(a:Rational,places:number):Rational {
 const scale=10n**BigInt(places),scaled=a.n*scale,negative=scaled<0n,abs=negative?-scaled:scaled;
 const quotient=abs/a.d+(abs%a.d*2n>=a.d?1n:0n);
 return {n:negative?-quotient:quotient,d:scale};
}
const equal=(a:Rational,b:Rational)=>a.n*b.d===b.n*a.d;
function typeOf(value:unknown){return value===null?'null':Array.isArray(value)?'array':typeof value;}

/** Checks the complete original output; never strips fences/suffixes or rewrites evidence. */
export function checkResultContract(text:string,contract:ResultContract):ResultContractCheck[] {
 const out:ResultContractCheck[]=[],check=(id:string,label:string,pass:boolean,message:string)=>out.push({id,label,status:pass?'passed':'failed',message});
 const parsedContract=resultContractSchema.safeParse(contract);
 if(!parsedContract.success){check('contract','交付检查合同',false,'检查合同不受支持，需要核对原声明。');return out;}
 let value:unknown;
 try{if(text.length>256000)throw Error();value=JSON.parse(text);check('json','完整 JSON 格式',true,'已解析完整交付文本，包括结尾；未删除任何内容。');}
 catch{check('json','完整 JSON 格式',false,'完整交付不是合法 JSON；请检查代码围栏、对象外说明或格式错误。');return out;}
 const c=parsedContract.data;if(!c.fields&&!c.equations?.length)return out;
 if(value===null||typeof value!=='object'||Array.isArray(value)){check('object','声明的字段与计算',false,'字段与计算检查要求 JSON 对象。');return out;}
 const object=value as Record<string,unknown>,has=(key:string)=>Object.prototype.hasOwnProperty.call(object,key);
 if(c.fields){
  if(c.allowExtraFields===false){const extras=Object.keys(object).filter(k=>!Object.prototype.hasOwnProperty.call(c.fields,k));check('keys','固定字段集合',extras.length===0,extras.length?'包含未声明的字段：'+extras.join('、'):'未出现额外字段。');}
  for(const [key,rule] of Object.entries(c.fields)){
   if(!has(key)){if(rule.required!==false)check('field:'+key,key+' 字段',false,'缺少必填字段。');continue;}
   let sameType=typeOf(object[key])===rule.type;
   if(rule.type==='decimal-string'){try{if(typeof object[key]!=='string')throw Error();decimal(object[key],true);sameType=true;}catch{sameType=false;}}check('type:'+key,key+' 类型',sameType,'声明类型：'+rule.type+'。');if(!sameType)continue;
   if(rule.decimalPlaces!==undefined){try{
    const n=decimal(object[key],rule.type==='decimal-string'),fixed=rule.type==='decimal-string';
    const valid=fixed?String(object[key]).split('.')[1]?.length===rule.decimalPlaces||rule.decimalPlaces===0&&!String(object[key]).includes('.'):(n.n*10n**BigInt(rule.decimalPlaces))%n.d===0n;
    check('precision:'+key,key+' 金额精度',valid,(fixed?'固定 ':'最多 ')+rule.decimalPlaces+' 位小数；不自动改写交付值。');
   }catch(e){check('precision:'+key,key+' 金额精度',false,(e as Error).message);}}
   if(Object.prototype.hasOwnProperty.call(rule,'expected')){let matches=false;try{matches=typeof rule.expected==='number'?equal(decimal(object[key],rule.type==='decimal-string'),decimal(rule.expected)):object[key]===rule.expected;}catch{}check('expected:'+key,key+' 声明值',matches,'与创建时明确声明的值比较；不判断未声明的事实。');}
  }
 }
 for(const [index,equation] of (c.equations??[]).entries()){
  try{
   const reference=(key:string)=>decimal(has(key)?object[key]:undefined,c.fields?.[key]?.type==='decimal-string');
   const values=equation.operands.map(v=>typeof v==='object'?multiply(reference(v.field),decimal(v.coefficient)):typeof v==='string'?reference(v):decimal(v));
   let expected: Rational;
   if(equation.operator==='sum')expected=values.reduce(add,{n:0n,d:1n});
   else if(equation.operator==='subtract')expected=values.slice(1).reduce((a,b)=>add(a,{n:-b.n,d:b.d}),values[0]);
   else if(equation.operator==='multiply')expected=values.reduce(multiply,{n:1n,d:1n});
   else expected=multiply(multiply(values[0],values[1]),{n:1n,d:100n});
   if(equation.decimalPlaces!==undefined)expected=rounded(expected,equation.decimalPlaces);
   const actual=reference(equation.field);
   check('equation:'+index,equation.field+' 计算',equal(expected,actual),'按已声明的 '+equation.operator+' 算式复算'+(equation.decimalPlaces===undefined?'，不隐式舍入。':'，采用十进制四舍五入到 '+equation.decimalPlaces+' 位。'));
  }catch(e){check('equation:'+index,equation.field+' 计算',false,(e as Error).message);}
 }
 return out;
}

/** Compare corresponding numeric values in complete JSON documents. Agreement
 * alone does not establish the correctness of either author's calculation. */
export function compareExpertNumbers(expertText:string,finalText:string,contract?:ResultContract):ResultContractCheck[] {
 if(expertText===finalText)return [];
 let expert:unknown,final:unknown;
 try{expert=JSON.parse(expertText);final=JSON.parse(finalText);}catch{return [];}
 const differences:ResultContractCheck[]=[];
 const checks=contract?checkResultContract(finalText,contract):[];
 const confirmed=new Set<string>();
 for(const [index,equation] of (contract?.equations??[]).entries()){
  if(!checks.some(check=>check.id==='equation:'+index&&check.status==='passed'))continue;
  const sameInputs=equation.operands.every(operand=>{
   if(typeof operand==='number')return true;
   const field=typeof operand==='string'?operand:operand.field;
   return expert!==null&&typeof expert==='object'&&final!==null&&typeof final==='object'&&
    Object.is((expert as Record<string,unknown>)[field],(final as Record<string,unknown>)[field]);
  });
  if(sameInputs)confirmed.add(equation.field);
 }
 const pending:{original:unknown;submitted:unknown;pointer:string;topField?:string}[]=[
  {original:expert,submitted:final,pointer:''},
 ];
 while(pending.length&&differences.length<12){
  const {original,submitted,pointer,topField}=pending.pop()!;
  if(original===submitted)continue;
  const rule=topField&&contract?.fields&&Object.hasOwn(contract.fields,topField)?contract.fields[topField]:undefined;
  const decimalString=rule?.type==='decimal-string'&&typeof original==='string'&&original.length<=40&&/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(original);
  const numeric=typeof original==='number'&&Number.isFinite(original)||decimalString;
  if(numeric){
   if(topField&&confirmed.has(topField)||rule&&Object.hasOwn(rule,'expected')&&rule.expected===submitted)continue;
   const key=pointer||'(根值)';
   differences.push({id:'expert-number:'+key,label:'专家与汇总数值 '+key,status:'failed',
    message:'专家交付为 '+String(original)+'，最终汇总为 '+(typeof submitted==='number'||decimalString&&typeof submitted==='string'&&submitted.length<=40?String(submitted):'其他类型')+'。请结合原材料核实，并在后续版本给出正确值。'});
   continue;
  }
  if(!original||!submitted||typeof original!=='object'||typeof submitted!=='object'||Array.isArray(original)!==Array.isArray(submitted))continue;
  for(const key of Object.keys(original)){
   if(!Object.hasOwn(submitted,key))continue;
   pending.push({original:(original as Record<string,unknown>)[key],submitted:(submitted as Record<string,unknown>)[key],
    pointer:pointer+'/'+key.replaceAll('~','~0').replaceAll('/','~1'),topField:pointer===''?key:undefined});
  }
 }
 return differences;
}
