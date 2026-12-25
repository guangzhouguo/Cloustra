import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import {paintOverviewDimensions,PAINT_OVERVIEW_SCALES,type PaintRect} from '../shared/paint';
import {paintSelection,type PaintQuality} from './paint-quality';

const overviews=PAINT_OVERVIEW_SCALES,scales=[.25,.5,1] as const;
const dimensions=(width:number,height:number)=>`${width} × ${height}`;
/** Draft movement stays local; only release commits an expensive canvas change. */
export function PaintQualityPanel({value,busy,original,region,onApply,onClose}:{
 value:PaintQuality;busy:boolean;original:{width:number;height:number}|null;region:PaintRect|null;
 onApply:(next:PaintQuality)=>Promise<void>;onClose:()=>void;
}){
 const [draft,setDraft]=useState(value),[pending,setPending]=useState(false);
 const latest=useRef(value),draftRef=useRef(value),dragging=useRef<number|null>(null),applying=useRef(false);
 const timer=useRef<ReturnType<typeof setTimeout>|null>(null);
 latest.current=value;
 const cancel=()=>{if(timer.current){clearTimeout(timer.current);timer.current=null;}};
 useEffect(()=>()=>cancel(),[]);
 useEffect(()=>{if(!busy&&!pending&&dragging.current===null){setDraft(value);draftRef.current=value;}},[value,busy,pending]);
 const commit=async(next:PaintQuality)=>{
  cancel();if(busy||applying.current||next.overviewScale===latest.current.overviewScale&&next.scale===latest.current.scale)return;
  applying.current=true;setPending(true);
  try{await onApply(next);}finally{applying.current=false;setPending(false);}
 };
 const change=(key:keyof PaintQuality,index:number)=>{
  const next={...draftRef.current,...(key==='overviewScale'?{overviewScale:overviews[index]}:{scale:scales[index]})};
  draftRef.current=next;setDraft(next);cancel();
  // Keyboard and assistive controls can change ranges without pointer events.
  if(dragging.current===null)timer.current=setTimeout(()=>void commit(next),350);
 };
 const range=(key:keyof PaintQuality)=>({
  type:'range',min:0,max:key==='overviewScale'?overviews.length-1:scales.length-1,step:1,disabled:busy||pending,
  value:key==='overviewScale'?overviews.indexOf(draft.overviewScale):scales.indexOf(draft.scale),
  onChange:(e:React.ChangeEvent<HTMLInputElement>)=>change(key,Number(e.currentTarget.value)),
  onPointerDown:(e:React.PointerEvent<HTMLInputElement>)=>{cancel();dragging.current=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);},
  onPointerUp:(e:React.PointerEvent<HTMLInputElement>)=>{if(dragging.current!==e.pointerId)return;dragging.current=null;void commit(draftRef.current);},
  onPointerCancel:()=>{cancel();dragging.current=null;draftRef.current=latest.current;setDraft(latest.current);},
  onKeyUp:(e:React.KeyboardEvent<HTMLInputElement>)=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(e.key))void commit(draftRef.current);},
  onBlur:()=>{if(dragging.current===null)void commit(draftRef.current);},
 });
 const preview=original?paintOverviewDimensions(original,draft.overviewScale):null;
 const overviewSize=preview?dimensions(preview.width,preview.height):null;
 const selection=original&&region?paintSelection([region.x,region.y,region.width,region.height],original,draft.scale):null;
 const regionSize=selection?dimensions(Math.ceil(selection.rect.width*selection.scale),Math.ceil(selection.rect.height*selection.scale)):null;
 return <section className="paint-quality" aria-label={uiText('绘画精度')}>
  <header><strong>{uiText('绘画精度')}</strong><button type="button" aria-label={uiText('关闭精度设置')} disabled={busy||pending} onClick={()=>{cancel();onClose();}}>×</button></header>
  <div className="paint-quality-original"><span>{uiText('原图')}<small>{uiText('保持原尺寸')}</small></span><strong>{original?dimensions(original.width,original.height):uiText('打开图片后显示')}</strong></div>
  <label><span>{uiText('选区精度')}<output>{Math.round(draft.scale*100)}%{draft.scale===1?uiText(' · 原像素'):''}</output></span>
   <input {...range('scale')} aria-label={uiText('局部绘画精度')} aria-valuetext={`${Math.round(draft.scale*100)}%${regionSize?'，'+regionSize+uiText(' 像素'):''}`}/>
   <span className="paint-quality-ticks" aria-hidden="true"><span>{uiText('25% 轻量')}</span><span>50%</span><span>100%</span></span>
   <small>{regionSize?uiText('加载 {0} 像素', regionSize):uiText('选择区域后显示加载尺寸')}</small>
  </label>
  <label><span>{uiText('总览精度')}<output>{Math.round(draft.overviewScale*100)}%</output></span>
   <input {...range('overviewScale')} aria-label={uiText('总览分辨率')} aria-valuetext={`${Math.round(draft.overviewScale*100)}%${overviewSize?'，'+overviewSize+uiText(' 像素'):''}`}/>
   <span className="paint-quality-ticks" aria-hidden="true"><span>{uiText('10% 省流')}</span><span>50%</span><span>100%</span></span>
   <small>{preview?uiText('加载 {0} 像素{1}', overviewSize, preview.limited?uiText(' · 轻量上限，实际 {0}%', Math.round(preview.ratio*100)):""):uiText('按原图比例加载')}</small>
  </label>
  <small className="paint-quality-hint">{uiText('松手后加载，切换前自动保存。低精度笔触的细节较少。')}</small>
  {(busy||pending)&&<span className="paint-quality-pending" role="status"><span className="paint-spinner"/>{uiText('正在调整')}</span>}
 </section>;
}
