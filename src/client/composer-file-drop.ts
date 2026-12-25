type Transfer = Pick<DataTransfer,'types'|'dropEffect'> & {files:ArrayLike<File>;
  items?: ArrayLike<{kind:string;webkitGetAsEntry?:()=>{isDirectory:boolean}|null}>;
};
interface DropEvent {dataTransfer:Transfer;preventDefault():void;stopPropagation():void}
interface DropOptions {disabled:boolean;onFiles(files:File[]):void;onError(message:string):void;onActive(active:boolean):void}
const hasFiles=(transfer:Transfer)=>Array.from(transfer.types).includes('Files')||Array.from(transfer.items??[]).some(item=>item.kind==='file');

/** Read File objects synchronously while the drop's data store is accessible. */
export function createFileDropHandlers(options:()=>DropOptions){
  let depth=0;
  const reset=()=>{depth=0;options().onActive(false);};
  const claim=(event:DropEvent)=>{if(!hasFiles(event.dataTransfer))return false;event.preventDefault();event.stopPropagation();return true;};
  return {
    reset,
    onDragEnter(event:DropEvent){if(!claim(event))return;depth++;if(!options().disabled)options().onActive(true);},
    onDragOver(event:DropEvent){if(!claim(event))return;event.dataTransfer.dropEffect=options().disabled?'none':'copy';},
    onDragLeave(event:DropEvent){if(!claim(event))return;if(--depth<=0)reset();},
    onDragEnd:reset,
    onDrop(event:DropEvent){
      if(!claim(event))return;reset();
      const {disabled,onFiles,onError}=options();
      if(disabled){onError('当前会话暂不能添加文件。');return;}
      if(Array.from(event.dataTransfer.items??[]).some(item=>item.webkitGetAsEntry?.()?.isDirectory)){
        onError('暂不支持直接拖入文件夹，请选择其中的文件，或压缩后上传。');return;
      }
      const files=Array.from(event.dataTransfer.files);
      if(!files.length){onError('未能读取拖入的文件，请从文件夹重新拖入。');return;}
      onFiles(files);
    },
  };
}
