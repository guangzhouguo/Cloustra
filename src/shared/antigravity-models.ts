type AntigravityModel={
  id:string;
  name:string;
  reasoningLevels?:string[];
  defaultReasoningLevel?:string;
};

// Published "agy models" examples: https://antigravity.google/docs/cli/headless/
// This is a list of requestable IDs, not a probe of the signed-in account's plan.
const levels=['low','medium','high','xhigh'];
export const antigravityModelCatalog:AntigravityModel[]=[
  {id:'flash_lite',name:'Flash Lite'},
  {id:'flash',name:'Flash'},
  {id:'pro',name:'Pro'},
  {id:'gemini-4-neon',name:'Gemini Neon',reasoningLevels:[...levels],defaultReasoningLevel:'high'},
  {id:'gemini-helium',name:'Gemini Helium',reasoningLevels:[...levels],defaultReasoningLevel:'high'},
  {id:'gemini-4-hydrogen',name:'Gemini Hydrogen',reasoningLevels:[...levels],defaultReasoningLevel:'medium'},
  {id:'gemini-4-carbon',name:'Gemini Carbon',reasoningLevels:['low','medium','high'],defaultReasoningLevel:'medium'},
  {id:'gemini-pro-orchestrator-neon',name:'Orchestrator (Neon)'},
  {id:'gemini-pro-orchestrator',name:'Orchestrator (Carbon)'}
];

// agentapi takes a single --model value. Only build it from the local catalog.
const variants=antigravityModelCatalog.flatMap(({id,reasoningLevels,defaultReasoningLevel})=>
  (reasoningLevels??[undefined]).map(level=>({
    id,level,defaultReasoningLevel,value:level?`${id}-${level}`:id
  })));
export const antigravityModelIds=variants.map(item=>item.value) as [string,...string[]];

export function encodeAntigravityModel(id:string,level?:string):string|undefined{
  return variants.find(item=>item.id===id&&item.level===(level===undefined?item.defaultReasoningLevel:level))?.value;
}

export function decodeAntigravityModel(value:string):{id:string;level?:string}|undefined{
  const item=variants.find(item=>item.value===value);
  if(item)return item.level?{id:item.id,level:item.level}:{id:item.id};
}
