/** Resizing an iframe does not make WebKit reveal a selection it already focused.
 * Move only the paper's own scrollport, without touching focus, selection or IME. */
export function keepWordCaretVisible(paper:HTMLElement){
  const doc=paper.ownerDocument;
  let pending=0;
  const reveal=()=>{
    pending=0;
    if(!paper.contains(doc.activeElement))return;
    let caret=paper.querySelector('.docx-editor-one-surface__caret')?.getBoundingClientRect();
    if(!caret?.height){
      const selection=doc.getSelection();
      if(!selection?.isCollapsed||!selection.rangeCount||!paper.contains(selection.focusNode))return;
      caret=selection.getRangeAt(0).getBoundingClientRect();
    }
    if(!caret.height)return;
    const view=paper.getBoundingClientRect();
    const shift=(start:number,end:number,min:number,max:number)=>start<min?start-min:end>max?end-max:0;
    const top=shift(caret.top,caret.bottom,view.top+8,view.top+paper.clientHeight-8);
    const left=shift(caret.left,caret.right,view.left+8,view.left+paper.clientWidth-8);
    if(top||left)paper.scrollBy({top,left,behavior:'instant'});
  };
  const schedule=()=>{if(!pending)pending=requestAnimationFrame(reveal);};
  const observer=new ResizeObserver(schedule);observer.observe(paper);
  paper.addEventListener('focusin',schedule);schedule();
  return ()=>{observer.disconnect();paper.removeEventListener('focusin',schedule);cancelAnimationFrame(pending);};
}
