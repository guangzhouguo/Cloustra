import {uiText} from './language';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {FileSearchVerification,SearchHit} from '../shared/unified-search';
import {apiPost,errorText,isLocalContentAccess,getAccessSignal} from './api';
import {fileIndexText,streamFileSearch} from './file-search-stream';
import {FileCollectionPreview} from './FileCollectionPreview';
import {candidateKey,fileConversationClauses} from './file-conversation-selection';
import './file-search-conversation.css';

type Instructions=ReturnType<typeof fileConversationClauses>;

function CandidateActions({hit,instructions}:{hit:SearchHit;instructions:Instructions}) {
  const [phrase,setPhrase]=useState(instructions.phrase);
  const [check,setCheck]=useState({phrase:instructions.phrase,index:0});
  const [result,setResult]=useState<FileSearchVerification|null>(null);
  const [pending,setPending]=useState(false),[error,setError]=useState('');
  const [requestedPreview,setPreview]=useState(false);
  const preview=requestedPreview||instructions.collect;
  useEffect(()=>{
    const controller=new AbortController();
    setResult(null);setError('');setPending(!!check.phrase);
    if(check.phrase)void Promise.resolve().then(async()=>{
        if(controller.signal.aborted)return;
        const response=await apiPost<FileSearchVerification>('/api/unified-search/files/'+encodeURIComponent(hit.id)+'/verify',
          {phrase:check.phrase,mtime:hit.mtime},15000,controller.signal);
        if(!controller.signal.aborted)setResult(response);
      }).catch(e=>{if(!controller.signal.aborted)setError(errorText(e));}).finally(()=>{
        if(!controller.signal.aborted)setPending(false);
      });
    return ()=>controller.abort();
  },[hit.id,hit.mtime,check]);
  const verified=result?.status==='matched' && phrase.trim()===check.phrase;
  return <section className="file-chat-selection" aria-label={uiText('所选文件')}>
    <strong>{hit.name}</strong><div className="file-chat-path">{hit.path}</div>
    <label>{uiText('核验正文中的短语')}<input maxLength={120} value={phrase} onChange={e=>{setPhrase(e.target.value);setResult(null);}}/></label>
    <button type="button" className="button" disabled={!phrase.trim()||pending} onClick={()=>setCheck({phrase:phrase.trim(),index:check.index+1})}>{uiText('核验正文')}</button>
    {pending&&<p role="status">{uiText('正在本机核验正文…')}</p>}
    {result&&phrase.trim()===check.phrase&&<p role="status">{result.status==='matched'?uiText('正文已核实'):uiText('正文尚未证实')} · {result.evidence}</p>}
    {error&&<p role="alert">{uiText(error)}</p>}
    {!preview&&<button type="button" className="button" onClick={()=>setPreview(true)}>{uiText('预览收录')}</button>}
    {preview&&(instructions.verify&&!verified
      ? <p>{uiText('收到核验依据后显示收录预览。')}</p>
      : <FileCollectionPreview hit={hit} destination={instructions.destination||undefined}/>)}
  </section>;
}

export function FileSearchConversation({query,followUp,onClose}:{query:string;followUp?:{id:number;text:string};onClose:()=>void}) {
  const [instructions,setInstructions]=useState(()=>fileConversationClauses(query));
  const [hits,setHits]=useState<SearchHit[]>([]),[phase,setPhase]=useState('正在查找本机文件…');
  const [choice,setChoice]=useState(''),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const [complete,setComplete]=useState(false);
  const ranks=useRef(new Map<number,Set<string>>()),lastFollowUp=useRef<number|undefined>(undefined);
  const active=useRef<AbortController|null>(null);
  const local=isLocalContentAccess();
  const search=fileConversationClauses(query).search;
  useEffect(()=>{
    if(!local)return;
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);active.current=controller;
    // A discarded React mount must not initiate a second model request.
    void Promise.resolve().then(async()=>{
      if(signal.aborted)return;
      if(!search){setPhase('请先描述要找的文件。');setComplete(true);return;}
      const data=await streamFileSearch({source:'file',query:search,use_dsh:true,use_feedback:true,use_spotlight:true,local_sources_only:true},signal,s=>{
        if(!signal.aborted){setHits(s.results);setPhase(s.stage==='local'?'已找到候选，正在扩展检索词…':'正在核对第 '+s.round+' 轮候选…');}
      });
      if(!signal.aborted){setHits(data.results);setPhase(fileIndexText(data.message));setComplete(true);}
    }).catch(e=>{if(!signal.aborted){setError(errorText(e));setPhase('查找中断');setComplete(true);}});
    return ()=>{controller.abort();};
  },[local,search]);
  // Ordinals refer to rows actually rendered. A rank that has changed occupant
  // cannot be resolved from the wording alone.
  useLayoutEffect(()=>{
    hits.forEach((hit,index)=>{
      let seen=ranks.current.get(index+1);
      if(!seen){seen=new Set();ranks.current.set(index+1,seen);}
      seen.add(candidateKey(hit));
    });
    if(choice&&!hits.some(hit=>candidateKey(hit)===choice)){setChoice('');setNotice('所选文件已变化，请重新选择。');}
  },[hits,choice]);
  useEffect(()=>{
    if(!followUp||lastFollowUp.current===followUp.id)return;
    lastFollowUp.current=followUp.id;
    const next=fileConversationClauses(followUp.text);
    setInstructions(old=>({...old,verify:old.verify||next.verify,phrase:next.verify?next.phrase:old.phrase,
      collect:old.collect||next.collect,destination:next.destination||old.destination}));
    if(next.ordinal!==undefined){
      const hit=hits[next.ordinal-1];
      if(!hit||ranks.current.get(next.ordinal)?.size!==1){
        setChoice('');setNotice('这个名次的文件尚未确定或已经换位，请按文件名选择。');return;
      }
      setChoice(candidateKey(hit));setNotice('');return;
    }
    if(!choice)setNotice('请选择要核验或收录的文件。');
  },[followUp,hits,choice]);
  if(!local)return null;
  const selected=hits.find(hit=>candidateKey(hit)===choice);
  return <section className="file-chat" aria-label={uiText('会话文件查找')}>
    <div className="file-chat-head"><h3>{uiText('本机文件')}</h3><button className="button" type="button" onClick={onClose}>{uiText('结束文件查找')}</button></div>
    <p>{query}</p>
    <p role="status">{phase}</p>
    {!complete&&<button className="button" type="button" onClick={()=>{active.current?.abort();setComplete(true);setPhase('已停止查找。');}}>{uiText('停止搜索')}</button>}
    {error&&<p role="alert">{uiText(error)}</p>}
    {hits.length>0&&<ol className="file-chat-candidates">{hits.map(hit=><li key={candidateKey(hit)}>
      <button type="button" className="file-chat-name" aria-pressed={choice===candidateKey(hit)} onClick={()=>{setChoice(candidateKey(hit));setNotice('');}}>{hit.name}</button>
      <div className="file-chat-path">{hit.path}</div>{hit.reasons.length>0&&<small>{hit.signature_image?.appearance==='ink_like'?hit.reasons.map(fileIndexText).join(' · '):fileIndexText(hit.reasons[0])}</small>}
      {hit.qualifier_verification && <p>{hit.qualifier_verification.evidence}</p>}
      <button type="button" className="button" onClick={()=>void apiPost('/api/unified-search/files/'+encodeURIComponent(hit.id)+'/open',{}).catch(e=>setNotice(errorText(e)))}>{uiText('打开')}</button>
    </li>)}</ol>}
    {notice&&<p role="status">{uiText(notice)}</p>}
    {selected&&<CandidateActions key={JSON.stringify([choice,instructions.phrase,instructions.verify])} hit={selected} instructions={instructions}/>}
  </section>;
}
