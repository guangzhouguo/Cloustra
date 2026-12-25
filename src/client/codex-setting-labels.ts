import {interfaceLanguage,uiText} from './language';
const effortLabels:Record<string,string>={minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高',ultra:'Ultra'};
export function effortLabel(effort:string,compact=false){
  if(!Object.hasOwn(effortLabels,effort))return effort;
  const label=effortLabels[effort];
  if(interfaceLanguage()==='en')return effort==='ultra'&&!compact?'Ultra (auto collaboration)':uiText(label);
  return compact?label:`${label}（${effort==='ultra'?'自动协作':effort}）`;
}
