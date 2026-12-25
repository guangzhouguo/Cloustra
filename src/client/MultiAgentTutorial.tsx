import {uiText} from './language';
import {useId,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import './multi-agent-tutorial.css';

export const tutorialObjective='把会议记录整理成待办清单，列出负责人和截止日期；没有提到的信息标为“待确认”。\n材料：小周周五前提交活动初稿；小林负责预算，时间待确认。';
export const multiAgentTutorialSteps=[
 {id:'welcome',screen:'list',target:'new',title:'从一个清楚的目标开始',body:'把要完成的事交给一位负责人，再按需要邀请专家协作。任务的进度、结果和验收都留在这里。',hint:'这段教程约 2 分钟。你可以随时退出，再从“教程”重新开始。'},
 {id:'kind',screen:'new',target:'kind',title:'选对任务的起点',body:'整理、比较或核查你提供的材料，选“文字任务”；修改已登记的项目，选“代码任务”。',hint:'“GPT 计划”接收 ChatGPT 制定的计划，提交后按已授权范围执行。'},
 {id:'objective',screen:'new',target:'objective',title:'说明要做什么，怎样算完成',body:'写下目标、提供材料，再说明希望得到什么结果。示例中的要求包含了输出格式和缺失信息的处理方式。',hint:'文字任务处理你提供的材料；需要用到的内容，请一并写清楚。'},
 {id:'lead',screen:'new',target:'lead',title:'让合适的负责人接手',body:'刚开始可以保留“自动选择”。简单文字交给 Fast · DeepSeek；代码和复杂核查由 Deep · Codex 负责。',hint:'在主机上可选择负责人；可用的专家取决于模式和已登记范围。负责人仍负责整合结果。'},
 {id:'scope',screen:'new',target:'scope',title:'代码任务先确认修改范围',body:'选择已经登记的项目。创建后，先核对允许修改的文件、项目基线和测试要求，再决定是否开始。',hint:'代码始终由 Codex 负责。手机可使用已登记项目；登记和管理项目在主机上完成。'},
 {id:'start',screen:'example',target:'start',title:'创建任务之后，再开始执行',body:'文字或代码任务先保存要求，等待你开始。文字任务点击“开始执行”；代码任务核对范围后点击“确认范围并开始”。',hint:'示例只展示操作位置。真正开始后，模型才会处理任务并产生用量。'},
 {id:'progress',screen:'list',target:'progress',title:'在这里找到下一步',body:'“进行中”查看正在处理的任务；“待我处理”集中显示等待开始、需要补充信息和待验收的任务；“已结束”保留历史。',hint:'打开任务可以看进度和用量。若结果待核对，请在主机核对原执行记录，避免重复提交。'},
 {id:'review',screen:'example',target:'review',title:'最后一步，由你验收',body:'对照原要求阅读结果。代码任务还要查看文件差异和最终测试。符合要求就填写意见并验收；有问题则记录修改意见。',hint:'如有逐项验收，请先核对检查项与证据。验收不会自动发布代码；完成教程后会回到原页面。'},
] as const;

type Rectangle={left:number;top:number;width:number;height:number};
type Layout={left:number;top:number;maxHeight:number;highlight:Rectangle|null;side:string};
function placement(target:Rectangle|null,width:number,height:number,viewport:Rectangle):Layout{
 const gap=16,edge=12,left=viewport.left+edge,top=viewport.top+edge,right=viewport.left+viewport.width-edge,bottom=viewport.top+viewport.height-edge;
 const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,Math.max(min,max)));
 const candidates=target?[
  {left:target.left+target.width+gap,top:target.top,side:'right'},
  {left:target.left,top:target.top+target.height+gap,side:'below'},
  {left:target.left,top:target.top-height-gap,side:'above'},
  {left:target.left-width-gap,top:target.top,side:'left'},
 ]:[];
 const candidate=candidates.map(p=>({...p,left:clamp(p.left,left,right-width),top:clamp(p.top,top,bottom-height)})).find(p=>target&&(p.left>=target.left+target.width+8||p.left+width<=target.left-8||p.top>=target.top+target.height+8||p.top+height<=target.top-8));
 return {...(candidate??{left:clamp(viewport.left+(viewport.width-width)/2,left,right-width),top:clamp(viewport.width<600?bottom-height:viewport.top+(viewport.height-height)/2,top,bottom-height),side:'center'}),maxHeight:viewport.height-edge*2,highlight:target};
}

/** A modal coach mark: native dialog owns keyboard focus and makes live actions inert. */
export function MultiAgentTutorial({step,workspace,local,legacy,managed,decisionPolicy,decisionKinds=[],onStep,onClose}:{step:number;workspace:RefObject<HTMLElement|null>;local:boolean;legacy?:boolean;managed?:boolean;decisionPolicy?:'dsh-v1';decisionKinds?:readonly ('text'|'code')[];onStep:(step:number)=>void;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),card=useRef<HTMLDivElement>(null),[layout,setLayout]=useState<Layout|null>(null);
 const maskId='agent-tour-'+useId().replace(/:/g,''),current=multiAgentTutorialSteps[step];
 const textDecision=decisionKinds.includes('text'),codeDecision=decisionKinds.includes('code');
 const decisionBody=textDecision&&codeDecision?'保留默认的“DeepSeek 安排”。DeepSeek 决定自行处理或请专家协作；代码由 Codex 在已登记范围内执行。':textDecision?'文字任务可保留“DeepSeek 安排”，由 DeepSeek 决定自行处理或请 Codex 协助。代码使用当前主机支持的执行方式。':codeDecision?'代码任务默认由 DeepSeek 制定计划，再由 Codex 在已登记范围内执行。文字任务使用当前主机支持的执行方式。':current.body;
 const body=managed&&current.id==='lead'?'DSH 选择执行者。可自行完成文字任务，或安排代码执行者单独、串行或并行工作。每项交付都经过 DSH 复核。':current.id==='lead'?(decisionPolicy==='dsh-v1'&&!decisionKinds.length?'DeepSeek 安排暂不可用。在主机上可明确选择执行方式；手机需等待 DeepSeek 恢复。':decisionBody):current.body;
 const hint=managed&&current.id==='lead'?'你只需提供目标和可用范围。需要独立核查时可在文字任务中勾选。':current.id==='lead'?(textDecision||codeDecision?local?'在主机上仍可明确选择执行方式；默认安排由 DeepSeek 在已有权限内决定，独立核查要求会保留。':'手机端使用主机支持的自动安排，无需选择模型或专家。代码仍由 Codex 执行。':!local?'手机端自动选择负责人，无需选择模型或专家。代码始终由 Codex 负责。':current.hint):current.id==='scope'&&codeDecision?'DeepSeek 负责规划与技术核查，Codex 执行代码。手机可使用已登记项目；登记和管理项目在主机上完成。':current.hint;
 const closeRef=useRef(onClose);closeRef.current=onClose;
 useLayoutEffect(()=>{
  const element=dialog.current!;
  element.showModal();
  return()=>element.close();
 },[workspace]);
 useLayoutEffect(()=>{
  let frame=0;
  const target=workspace.current?.querySelector<HTMLElement>(`[data-agent-tour="${current.target}"]`)??null;
  target?.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
  const measure=()=>{
   const visual=window.visualViewport,viewport={left:visual?.offsetLeft??0,top:visual?.offsetTop??0,width:visual?.width??innerWidth,height:visual?.height??innerHeight};
   const rect=target?.getBoundingClientRect(),container=workspace.current?.getBoundingClientRect();
   let highlight:Rectangle|null=null;
   if(rect&&rect.width>0&&rect.height>0){
    const left=Math.max(viewport.left+8,rect.left-6,container?.left??0),top=Math.max(viewport.top+8,rect.top-6,container?.top??0);
    const right=Math.min(viewport.left+viewport.width-8,rect.right+6,container?.right??Infinity),bottom=Math.min(viewport.top+viewport.height-8,rect.bottom+6,container?.bottom??Infinity);
    if(right>left&&bottom>top)highlight={left,top,width:right-left,height:bottom-top};
   }
   const box=card.current?.getBoundingClientRect();
   if(box){const next=placement(highlight,box.width,Math.min(box.height,viewport.height-24),viewport);setLayout(old=>JSON.stringify(old)===JSON.stringify(next)?old:next);}
  };
  const update=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(measure);};
  const observer=new ResizeObserver(update);if(target)observer.observe(target);if(card.current)observer.observe(card.current);if(workspace.current)observer.observe(workspace.current);
  window.addEventListener('resize',update);window.addEventListener('scroll',update,true);window.visualViewport?.addEventListener('resize',update);window.visualViewport?.addEventListener('scroll',update);
  measure();return()=>{cancelAnimationFrame(frame);observer.disconnect();window.removeEventListener('resize',update);window.removeEventListener('scroll',update,true);window.visualViewport?.removeEventListener('resize',update);window.visualViewport?.removeEventListener('scroll',update);};
 },[current,workspace,local,legacy,managed,decisionPolicy,textDecision,codeDecision]);
 const highlight=layout?.highlight;
 return createPortal(<dialog ref={dialog} className="agent-tutorial-shell" aria-labelledby={maskId+'-title'} aria-describedby={maskId+'-body'} onCancel={()=>closeRef.current()}>
  <svg className="agent-tutorial-veil" aria-hidden="true"><defs><mask id={maskId}><rect width="100%" height="100%" fill="white"/>{highlight&&<rect {...{x:highlight.left,y:highlight.top,width:highlight.width,height:highlight.height}} rx="14" fill="black"/>}</mask></defs><rect width="100%" height="100%" fill="rgba(12,21,36,.48)" mask={`url(#${maskId})`}/></svg>
  {highlight&&<div className="agent-tutorial-highlight" aria-hidden="true" style={highlight}/>}
  <div ref={card} className="agent-tutorial-card" data-placement={layout?.side} style={{left:layout?.left??12,top:layout?.top??12,maxHeight:layout?.maxHeight}}>
   <header><span className="agent-tutorial-kicker"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1Zm0 0v14" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/></svg>{uiText('Multi Agent 使用教程')}</span><button type="button" className="agent-tutorial-close" aria-label={uiText('退出教程')} onClick={onClose}>×</button></header>
   <div className="agent-tutorial-progress" aria-label={uiText('教程进度：第 {0} 步，共 {1} 步', step+1, multiAgentTutorialSteps.length)}><span style={{width:`${(step+1)/multiAgentTutorialSteps.length*100}%`}}/></div>
   <div className="agent-tutorial-copy" aria-live="polite" aria-atomic="true"><p className="agent-tutorial-count">{uiText('第 ')}{step+1} / {multiAgentTutorialSteps.length}{uiText(' 步 ')}<span>{uiText('· 跟着界面了解使用方法')}</span></p><h3 id={maskId+'-title'}>{uiText(current.title)}</h3><p id={maskId+'-body'}>{uiText(body)}</p><p className="agent-tutorial-hint">{uiText(hint)}</p>{legacy&&<p className="agent-tutorial-legacy-note">{uiText('当前主机使用旧版任务页，部分入口名称可能不同。')}</p>}</div>
   <footer><button type="button" className="agent-tutorial-previous" disabled={step===0} onClick={()=>onStep(step-1)}>{uiText('上一步')}</button><button type="button" className="agent-tutorial-next" onClick={()=>step===multiAgentTutorialSteps.length-1?onClose():onStep(step+1)}>{step===multiAgentTutorialSteps.length-1?uiText('完成教程'):uiText('下一步')}<span aria-hidden="true">{step===multiAgentTutorialSteps.length-1?'✓':'→'}</span></button></footer>
  </div>
 </dialog>,document.body);
}

/** Read-only examples use the workspace's controls and styles, never its mutation handlers. */
export function MultiAgentTutorialScene({step,local,managed,decisionPolicy,decisionKinds=[]}:{step:typeof multiAgentTutorialSteps[number];local:boolean;managed?:boolean;decisionPolicy?:'dsh-v1';decisionKinds?:readonly ('text'|'code')[]}){
 if(step.screen==='example')return <MultiAgentTutorialExample review={step.id==='review'} dshDecision={decisionKinds.includes('text')}/>;
 const code=step.id==='scope',dshDecision=decisionKinds.includes(code?'code':'text'),dshUnavailable=decisionPolicy==='dsh-v1'&&!dshDecision;
 return <div className="agent-tutorial-scene">
  <p className="agent-tutorial-example-label">{uiText('教程示例 · 你的草稿已保留')}</p>
  {step.screen==='list'?<><p>{managed?uiText('DSH 负责分派和交付复核，最终由你验收。'):decisionPolicy==='dsh-v1'?(decisionKinds.length?uiText('支持的任务默认由 DeepSeek 安排，执行后由你最终验收。'):uiText('DeepSeek 安排暂不可用；可在主机上明确选择执行方式。')):uiText('一个任务只有一位负责人。简单文字使用 Fast，代码与复杂任务使用 Deep；最终由你验收。')}</p><div data-agent-tour="progress" className="agent-center-filters" role="group" aria-label={uiText('示例任务筛选')}><button type="button" className="button" aria-pressed="true">{uiText('待我处理')}</button><button type="button" className="button">{uiText('进行中')}</button><button type="button" className="button">{uiText('已结束')}</button></div><p className="agent-center-empty">{uiText('从“新任务”开始，任务会按进度出现在这里。')}</p></>:<>
   <div data-agent-tour="kind" className="agent-center-types" role="group" aria-label={uiText('示例任务方式')}>{(['文字任务','代码任务','GPT 计划'] as const).map((label,index)=><button type="button" className="button" key={label} aria-pressed={index===(code?1:0)}>{uiText(label)}</button>)}</div>
   <div className="unified-agent-composer">
    <label data-agent-tour="objective">{uiText('你想完成什么？')}<textarea aria-label={uiText('示例任务目标')} rows={5} value={uiText(code?'为已登记项目增加一个搜索入口，并验证原有功能仍可正常使用。':tutorialObjective)} readOnly/></label>
    {code&&<label data-agent-tour="scope">{uiText('已登记项目')}<select aria-label={uiText('示例已登记项目')} defaultValue="example"><option value="example">{uiText('我的项目（教程示例）')}</option></select></label>}
    {local&&!managed&&<div data-agent-tour="lead" className="unified-agent-options"><label>{uiText('负责人模式')}<select aria-label={uiText('示例 Lead 模式')} defaultValue="auto"><option value="auto">{dshDecision?uiText('DeepSeek 安排'):decisionPolicy==='dsh-v1'?uiText('DeepSeek 安排（暂不可用）'):uiText('自动选择')}</option></select></label>{!dshDecision&&!dshUnavailable&&<label>{uiText('专家协作')}<select aria-label={uiText('示例专家协作')} defaultValue="none"><option value="none">{uiText('无专家')}</option></select></label>}</div>}
    {!code&&<label><input type="checkbox" checked={false} readOnly/>{dshDecision||dshUnavailable?uiText('需要独立核查'):uiText('需要复杂核查（自动选择 Codex）')}</label>}
    <p data-agent-tour={!local||managed?'lead':undefined}>{managed?(dshUnavailable?uiText('请在主机上恢复 DSH 后再开始。'):uiText('DSH 根据任务分派，在交付前复核结果。')):dshUnavailable?uiText('此任务类型的 DeepSeek 安排暂不可用，可在主机上明确选择执行方式，或等待恢复。'):code?(dshDecision?uiText('DeepSeek 制定计划与验收要求，Codex 在已登记范围内执行。创建后先核对合同，再开始执行。'):uiText('代码由 Codex Lead 负责，范围与测试沿用已登记合同。创建后先核对合同，再开始执行。')):dshDecision?uiText('DeepSeek 安排处理你提供的文字与材料，按需请 Codex 协助；独立核查要求会保留。创建后再开始执行。'):local?uiText('处理你提供的文字与材料，不自动读取本机文件或网页。创建后再开始执行。'):uiText('手机端自动选择负责人。处理你提供的文字与材料，创建后再开始执行。')}</p>
    <button type="button" className="button primary" disabled={dshUnavailable}>{uiText('创建任务')}</button>
   </div>
  </>}
 </div>;
}

function MultiAgentTutorialExample({review,dshDecision}:{review:boolean;dshDecision:boolean}){
 return <section className="agent-tutorial-example" aria-label={uiText('教程示例任务')}>
  <p className="agent-tutorial-example-label">{uiText('教程示例 · 仅作讲解')}</p>
  <div className="unified-agent-summary"><span>{review?uiText('待你验收'):uiText('等待开始')}</span><strong>{dshDecision?uiText('DeepSeek 安排'):'Fast · DeepSeek Lead'}</strong></div>
  <h3>{uiText('把会议记录整理成待办清单')}</h3>
  {review?<><div className="agent-tutorial-example-result"><h4>{uiText('任务结果')}</h4><ul><li>{uiText('小周：提交活动初稿，截止本周五。')}</li><li>{uiText('小林：整理活动预算，截止时间待确认。')}</li></ul></div><div data-agent-tour="review" className="agent-tutorial-example-actions"><p>{uiText('核对结果后，填写你的验收意见')}</p><span className="button primary">{uiText('验收通过')}</span><span className="button">{uiText('记录修改意见')}</span></div></>:<><p>{uiText('目标和材料已保存。确认要求后，再开始执行。')}</p><div data-agent-tour="start" className="agent-tutorial-example-actions"><span className="button primary">{uiText('开始执行')}</span><span className="button">{uiText('停止任务')}</span></div></>}
 </section>;
}
