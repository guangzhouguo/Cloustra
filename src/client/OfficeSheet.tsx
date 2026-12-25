import {uiText} from './language';
import {excelRange} from './sheet-live-assistance';
import {useMemo,useRef,useState} from 'react';
import {defaultRangeExtractor,useVirtualizer} from '@tanstack/react-virtual';
import type {UwOfficeContent,UwOfficeBlock} from '../shared/uw-documents';
import {excelColumn,type OfficeContentDraft} from './office-content-client';
/** A bounded moving window supports every Excel address without a million DOM rows. */
export function OfficeSheet({section,draft,origin,disabled,onChange,activeAddress,onSelect,selectedRange}:{section:UwOfficeContent['sections'][number];draft:OfficeContentDraft;origin:{row:number;column:number};disabled:boolean;onChange:()=>void;activeAddress?:string;onSelect?:(address:string,extend?:boolean)=>void;selectedRange?:string}) {
  const extended=useRef(false),viewport=useRef<HTMLDivElement>(null),[focused,setFocused]=useState<number|null>(null);
  const blocks=useMemo(()=>new Map(section.blocks.filter(block=>block.address).map(block=>[block.address!.toUpperCase(),block])),[section]);
  const count=Math.min(1000,1048577-origin.row),columns=Math.min(8,16385-origin.column);
  let selected:ReturnType<typeof excelRange>|undefined;try{if(selectedRange)selected=excelRange(selectedRange);}catch{}
  const grid={gridTemplateColumns:`54px repeat(${columns},minmax(112px,1fr))`,width:'100%',minWidth:54+columns*112};
  const virtual=useVirtualizer({count,getScrollElement:()=>viewport.current,estimateSize:()=>36,overscan:4,initialRect:{width:950,height:360},rangeExtractor:range=>{
    const visible=defaultRangeExtractor(range);return focused!==null&&!visible.includes(focused)?[...visible,focused].sort((a,b)=>a-b):visible;
  }});
  return <div className="office-virtual-sheet" ref={viewport} role="table" aria-label={uiText('{0} 可编辑单元格', section.title)} aria-rowcount={count+1} aria-colcount={columns+1}>
    <div className="office-grid-header" role="row" style={grid}><span role="columnheader">{uiText('行')}</span>{Array.from({length:columns},(_,index)=><span role="columnheader" key={index}>{excelColumn(origin.column+index)}</span>)}</div>
    <div style={{height:virtual.getTotalSize(),position:'relative',minWidth:grid.minWidth}}>
      {virtual.getVirtualItems().map(row=><div role="row" aria-rowindex={row.index+2} className="office-grid-row" key={row.key} style={{...grid,position:'absolute',top:0,left:0,height:36,transform:`translateY(${row.start}px)`}}>
        <span role="rowheader">{origin.row+row.index}</span>{Array.from({length:columns},(_,index)=>{
          const address=`${excelColumn(origin.column+index)}${origin.row+row.index}`;
          const block:UwOfficeBlock=blocks.get(address)??{id:`${section.id}:cell:${address}`,address,text:'',valueType:'string'};
          return <span role="cell" key={address} data-active={activeAddress===address||undefined} data-selected={selected&&origin.row+row.index>=selected.top&&origin.row+row.index<=selected.bottom&&origin.column+index>=selected.left&&origin.column+index<=selected.right||undefined}><input aria-label={`${section.title} ${address}`} value={draft.block(block).text} style={{fontWeight:draft.block(block).style?.bold?'bold':undefined,fontStyle:draft.block(block).style?.italic?'italic':undefined,color:draft.block(block).style?.fontColor?'#'+draft.block(block).style!.fontColor:undefined,background:draft.block(block).style?.fillColor?'#'+draft.block(block).style!.fillColor:undefined,textAlign:draft.block(block).style?.alignment}} disabled={disabled} onPointerDown={event=>{extended.current=event.shiftKey;if(event.shiftKey)onSelect?.(address,true);}} onFocus={()=>{setFocused(row.index);if(!extended.current)onSelect?.(address);extended.current=false;}} onBlur={()=>setFocused(null)} onChange={event=>{draft.setText(block,event.target.value);onChange();}}/></span>;
        })}
      </div>)}
    </div>
  </div>;
}
