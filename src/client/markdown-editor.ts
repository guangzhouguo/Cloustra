import {uiText} from './language';
import {createElement} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {MarkdownFigure,markdownFigureUrl} from './MarkdownFigure';
import {Facet,StateEffect,StateField,EditorState,type Extension} from '@codemirror/state';
import {Decoration,EditorView,ViewPlugin,WidgetType,type DecorationSet,type ViewUpdate} from '@codemirror/view';
import katex from 'katex';
import {parseMarkdownDocument,type MarkdownDocumentPresentation,type MarkdownMath} from './markdown-document';
import 'katex/dist/katex.min.css';
import './markdown-editor.css';
import {scrollDocumentEquation} from './document-equation';
import './document-equation.css';

const mode=Facet.define<'rich'|'source','rich'|'source'>({combine:values=>values[0]??'source'});
const focused=StateEffect.define<boolean>(),composing=StateEffect.define<boolean>();
const styledLineContent=Decoration.mark({class:'cm-md-styled-line-content'});
const displayMathMarkup=new WeakMap<MarkdownMath,string>();
type Presentation={parsed:MarkdownDocumentPresentation;decorations:DecorationSet;focused:boolean;composing:boolean};

class TextWidget extends WidgetType {
 constructor(readonly text:string,readonly className='cm-md-marker'){super();}
 eq(other:TextWidget){return this.text===other.text&&this.className===other.className;}
 toDOM(view:EditorView){const span=view.dom.ownerDocument.createElement('span');span.className=this.className;span.textContent=this.text;span.setAttribute('aria-hidden','true');return span;}
 ignoreEvent(){return false;}
}
const figureBase=Facet.define<string,string>({combine:values=>values[0]??''});
const figureRoots=new WeakMap<HTMLElement,Root>();
class FigureWidget extends WidgetType {
 constructor(readonly src:string,readonly alt:string){super();}
 eq(other:FigureWidget){return this.src===other.src&&this.alt===other.alt;}
 toDOM(view:EditorView){
  const host=view.dom.ownerDocument.createElement('span');
  const root=createRoot(host);figureRoots.set(host,root);
  root.render(createElement(MarkdownFigure,{src:this.src,alt:this.alt,onLoad:()=>view.requestMeasure()}));
  return host;
 }
 destroy(dom:HTMLElement){const root=figureRoots.get(dom);figureRoots.delete(dom);queueMicrotask(()=>root?.unmount());}
 ignoreEvent(){return false;}
}
class MathWidget extends WidgetType {
 constructor(readonly math:MarkdownMath,readonly readOnly:boolean,readonly tableCell=false){super();}
 eq(other:MathWidget){return this.readOnly===other.readOnly&&this.tableCell===other.tableCell&&this.math.tex===other.math.tex&&this.math.display===other.math.display&&this.math.contentFrom===other.math.contentFrom;}
 toDOM(view:EditorView){
  const element:HTMLElement=view.dom.ownerDocument.createElement(this.math.display?'div':'span');element.className='cm-md-math'+(this.math.display?' cm-md-math-display':'')+(this.tableCell?' cm-md-table-cell':'');element.tabIndex=0;
  element.setAttribute('role',this.readOnly?'region':'button');element.setAttribute('aria-label',this.readOnly?'数学公式，可左右滚动':'编辑数学公式');
  try{element.innerHTML=this.markup();}catch{element.textContent=this.math.tex;}
  if(this.math.display){
   const html=element.querySelector('.katex-display > .katex > .katex-html');
   const tag=html?.querySelector(':scope > .tag');
   if(html&&tag){
    const expression=element.ownerDocument.createElement('span');
    expression.className='document-equation-expression';
    for(const child of Array.from(html.childNodes))if(child!==tag)expression.append(child);
    html.prepend(expression);
    html.classList.add('document-numbered-equation');
    element.addEventListener('keydown',event=>scrollDocumentEquation(event,element));
   }
  }
  if(!this.readOnly){
   // This focus follows an explicit user activation; background updates never focus or blur.
   const edit=()=>{if(view.state.facet(EditorState.readOnly))return;view.dispatch({selection:{anchor:this.math.contentFrom},effects:focused.of(true)});view.focus();};
   element.addEventListener('click',event=>{event.preventDefault();edit();});
   element.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();edit();}});
  }
  return element;
 }
 ignoreEvent(){return true;}
 private markup(){
  const render=()=>katex.renderToString(this.math.tex,{displayMode:this.math.display,trust:false,strict:'ignore',throwOnError:false,maxExpand:1000,maxSize:20});
  if(!this.math.display)return render();
  let html=displayMathMarkup.get(this.math);
  if(html===undefined){html=render();displayMathMarkup.set(this.math,html);}
  return html;
 }
 get estimatedHeight(){
  if(!this.math.display)return -1;
  // KaTeX's top-level strut encodes the full height of a multi-row equation.
  // Use its 1.21em font scale and the editor's 16px text and vertical padding.
  try{
   const strut=this.markup().match(/class="strut" style="height:([\d.]+)em/);
   if(strut)return 16+Math.max(29,Number(strut[1])*1.21*16);
  }catch{/* Use the default for an unsupported equation. */}
  return 45;
 }
}
class LimitWidget extends WidgetType {
 toDOM(view:EditorView){const node=view.dom.ownerDocument.createElement('div');node.className='cm-md-limit';node.setAttribute('role','status');node.textContent=uiText('内容较长，已显示源码；原文和修改仍保留。');return node;}
}

function decorations(state:EditorState,parsed:MarkdownDocumentPresentation,hasFocus:boolean):DecorationSet {
 if(state.facet(mode)!=='rich')return Decoration.none;
 if(parsed.limited)return Decoration.set([Decoration.widget({widget:new LimitWidget(),block:true,side:-1}).range(0)]);
 const writable=hasFocus&&!state.facet(EditorState.readOnly),active=(from:number,to:number)=>writable&&state.selection.ranges.some(s=>s.from<=to&&s.to>=from);
 const activeLine=(at:number)=>{const line=state.doc.lineAt(at);return active(line.from,line.to);};
 const result=[];
 for(const line of parsed.lines){
  if((line.className.includes('cm-md-table')||line.className==='cm-md-delimiter')&&activeLine(line.from))continue;
  result.push(Decoration.line({class:line.className}).range(line.from));
  // CodeMirror samples short unmarked lines for its default line height.
  // Keep headings and code blocks out of that sample, since their typography
  // differs from normal paragraphs and would reset the entire height map.
  if(line.className.startsWith('cm-md-heading')||line.className==='cm-md-code-line'){
   const {from,to}=state.doc.lineAt(line.from);
   if(from<to)result.push(styledLineContent.range(from,to));
  }
 }
 for(const mark of parsed.marks){
  if(mark.className==='cm-md-table-cell'&&activeLine(mark.from))continue;
  if(mark.from===mark.to){if(mark.className==='cm-md-table-cell')result.push(Decoration.widget({widget:new TextWidget('\u200b','cm-md-table-cell'),side:1}).range(mark.from));continue;}
  result.push(Decoration.mark({class:mark.className,...(mark.url?{attributes:{'data-md-url':mark.url,title:'⌘/Ctrl + 点击打开链接'}}:{})}).range(mark.from,mark.to));
 }
 // A run of blank lines and standalone anchors is one Markdown block separator.
 // Keep one editable line for the preview margin and retain original positions.
 const anchorLines=new Set(parsed.hidden.filter(r=>r.anchor).map(r=>r.from));
 const compactLines=new Set<number>();
 function compactEquationGap(edge:number,step:-1|1){
  const boundary=state.doc.lineAt(edge);
  if(edge!==(step<0?boundary.from:boundary.to))return;
  const adjacent=boundary.number+step;
  if(adjacent<1||adjacent>state.doc.lines||compactLines.has(state.doc.line(adjacent).from))return;
  const lines=[];
  for(let n=adjacent;n>=1&&n<=state.doc.lines;n+=step){
   const line=state.doc.line(n);
   if(!anchorLines.has(line.from)&&line.text.trim())break;
   lines.push(line);
  }
  if(!lines.length)return;
  if(step<0)lines.reverse();
  const from=lines[0].from,to=lines[lines.length-1].to;
  if(active(from,to))return;
  for(const line of lines)compactLines.add(line.from);
  result.push(Decoration.line({class:'cm-md-equation-gap'}).range(from));
  if(from<to)result.push(Decoration.replace({}).range(from,to));
 }
 for(const math of parsed.math)if(!active(math.from,math.to)){
  const tableCell=!activeLine(math.from)&&parsed.marks.some(mark=>mark.className==='cm-md-table-cell'&&mark.from===math.from&&mark.to===math.to);
  if(math.display){compactEquationGap(math.from,-1);compactEquationGap(math.to,1);}
  result.push(Decoration.replace({widget:new MathWidget(math,state.facet(EditorState.readOnly),tableCell),block:math.display}).range(math.from,math.to));
 }
 // Merge adjacent/overlapping hidden markers, including nested quote/emphasis syntax.
 const hidden=parsed.hidden.filter(r=>r.anchor?!compactLines.has(r.from):!activeLine(r.from)).sort((a,b)=>a.from-b.from||b.to-a.to);
 const merged:typeof hidden=[];
 const emptyCells=parsed.marks.filter(mark=>mark.className==='cm-md-table-cell'&&mark.from===mark.to);
 for(const r of hidden){const last=merged.at(-1);if(last&&!last.replacement&&!r.replacement&&r.from<=last.to&&!emptyCells.some(cell=>cell.from>=last.to&&cell.from<=r.from))last.to=Math.max(last.to,r.to);else if(!last||last.from!==r.from||last.to!==r.to)merged.push({...r});}
 for(const r of merged){
  const src=r.image&&markdownFigureUrl(state.facet(figureBase),r.image.url);
  const widget=src&&r.image?new FigureWidget(src,r.image.alt):r.replacement?new TextWidget(r.replacement):undefined;
  result.push(Decoration.replace({widget}).range(r.from,r.to));
 }
 return Decoration.set(result,true);
}
const presentation=StateField.define<Presentation>({
 create(state){const parsed=parseMarkdownDocument(state.doc.toString());return {parsed,focused:false,composing:false,decorations:decorations(state,parsed,false)};},
 update(previous,tr){
  let hasFocus=previous.focused,ime=previous.composing;
  for(const effect of tr.effects){if(effect.is(focused))hasFocus=effect.value;if(effect.is(composing))ime=effect.value;}
  if(ime&&!tr.reconfigured)return {...previous,focused:hasFocus,composing:true,decorations:previous.decorations.map(tr.changes)};
  const parsed=tr.docChanged||previous.composing?parseMarkdownDocument(tr.state.doc.toString()):previous.parsed;
  if(parsed===previous.parsed&&!tr.selection&&!tr.reconfigured&&hasFocus===previous.focused)return previous;
  return {parsed,focused:hasFocus,composing:ime,decorations:decorations(tr.state,parsed,hasFocus)};
 },
 provide:field=>EditorView.decorations.from(field,value=>value.decorations),
});

// WebKit can change the scroller offset when CodeMirror replaces a virtual gap
// with equation widgets. Restore the offset before CodeMirror measures line
// heights and applies its own scroll correction.
const preserveViewportScroll=ViewPlugin.fromClass(class {
 private top:number|null=null;
 update(update:ViewUpdate){
  this.top=update.viewportChanged&&!update.transactions.length?update.view.scrollDOM.scrollTop:null;
 }
 docViewUpdate(view:EditorView){
  const top=this.top;this.top=null;
  if(top!==null&&Math.abs(view.scrollDOM.scrollTop-top)>1)view.scrollDOM.scrollTop=top;
 }
});

export function markdownPresentation(value:'rich'|'source',imageBase=''):Extension {
 return [mode.of(value),figureBase.of(imageBase),presentation,value==='rich'?preserveViewportScroll:[],EditorView.lineWrapping,EditorView.editorAttributes.compute([mode,presentation],state=>({'data-markdown-mode':state.facet(mode),class:state.facet(mode)==='rich'&&!state.field(presentation).parsed.limited?'cm-md-rich':''})),EditorView.domEventHandlers({
  focus:(_event,view)=>{view.dispatch({effects:focused.of(true)});return false;},
  blur:(_event,view)=>{view.dispatch({effects:focused.of(false)});return false;},
  compositionstart:(_event,view)=>{view.dispatch({effects:composing.of(true)});return false;},
  compositionend:(_event,view)=>{queueMicrotask(()=>{if(view.dom.isConnected)view.dispatch({effects:composing.of(false)});});return false;},
  click:(event,view)=>{
   if(!event.metaKey&&!event.ctrlKey)return false;
   const element=event.target as HTMLElement,url=element.closest<HTMLElement>('[data-md-url]')?.dataset.mdUrl;if(!url)return false;
   if(url.startsWith('#')){
    const anchor=view.state.field(presentation).parsed.hidden.find(mark=>mark.anchor===url.slice(1));
    if(!anchor)return false;
    view.dispatch({effects:EditorView.scrollIntoView(anchor.to,{y:'center'})});event.preventDefault();return true;
   }
   try{const target=new URL(url);if(!['http:','https:'].includes(target.protocol)||target.username||target.password)return false;view.dom.ownerDocument.defaultView?.open(target.href,'_blank','noopener,noreferrer');event.preventDefault();return true;}catch{return false;}
  },
 })];
}
