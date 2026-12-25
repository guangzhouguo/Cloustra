/** The formula owns keyboard focus. Only its expression pans when the number is fixed. */
export function scrollDocumentEquation(event:KeyboardEvent,container:HTMLElement){
 if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;
 const expression=container.querySelector<HTMLElement>('.document-equation-expression');
 if(!expression||expression.scrollWidth<=expression.clientWidth)return;
 event.preventDefault();
 event.stopPropagation();
 expression.scrollLeft+=event.key==='ArrowRight'?48:-48;
}
