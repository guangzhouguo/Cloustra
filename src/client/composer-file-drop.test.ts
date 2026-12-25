import {expect,it,vi} from 'vitest';
import {createFileDropHandlers} from './composer-file-drop';

function event(files:File[]=[],types=['Files'],directory=false){
  return {dataTransfer:{types,files,items:directory?[{kind:'file',webkitGetAsEntry:()=>({isDirectory:true})}]:[],dropEffect:'none' as DataTransfer['dropEffect']},preventDefault:vi.fn(),stopPropagation:vi.fn()};
}
it('accepts a mixed file drop once, suppressing browser navigation but leaving text drags alone',()=>{
  const onFiles=vi.fn(),onError=vi.fn(),onActive=vi.fn();
  const handlers=createFileDropHandlers(()=>({disabled:false,onFiles,onError,onActive}));
  const text=event([],['text/plain']);handlers.onDragOver(text);handlers.onDrop(text);
  expect(text.preventDefault).not.toHaveBeenCalled();expect(onFiles).not.toHaveBeenCalled();
  const files=[new File(['photo'],'photo.jpg'),new File(['pdf'],'report.pdf')],drop=event(files);
  handlers.onDragOver(drop);expect(drop.dataTransfer.dropEffect).toBe('copy');
  handlers.onDrop(drop);expect(drop.preventDefault).toHaveBeenCalled();expect(drop.stopPropagation).toHaveBeenCalled();
  expect(onFiles).toHaveBeenCalledExactlyOnceWith(files);expect(onError).not.toHaveBeenCalled();expect(onActive).toHaveBeenLastCalledWith(false);
});
it('keeps the highlight when entering children, then clears on leaving or drop',()=>{
  const onActive=vi.fn(),handlers=createFileDropHandlers(()=>({disabled:false,onFiles:vi.fn(),onError:vi.fn(),onActive}));
  handlers.onDragEnter(event());handlers.onDragEnter(event());handlers.onDragLeave(event());
  expect(onActive).toHaveBeenLastCalledWith(true);
  handlers.onDragLeave(event());expect(onActive).toHaveBeenLastCalledWith(false);
});
it('rejects directories and unreadable drops without sending partial files',()=>{
  const onFiles=vi.fn(),onError=vi.fn(),handlers=createFileDropHandlers(()=>({disabled:false,onFiles,onError,onActive:vi.fn()}));
  handlers.onDrop(event([new File(['ok'],'ok.txt')],['Files'],true));
  expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('文件夹'));
  handlers.onDrop(event());expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('读取'));
  expect(onFiles).not.toHaveBeenCalled();
});
it('uses the current session callback and blocks disabled drops without navigating away',()=>{
  const first=vi.fn(),second=vi.fn(),onError=vi.fn();let options={disabled:false,onFiles:first,onError,onActive:vi.fn()};
  const handlers=createFileDropHandlers(()=>options);
  handlers.onDragEnter(event());options={...options,onFiles:second};
  handlers.onDrop(event([new File(['x'],'x.txt')]));expect(first).not.toHaveBeenCalled();expect(second).toHaveBeenCalledOnce();
  options={...options,disabled:true};const drop=event([new File(['x'],'x.txt')]);handlers.onDrop(drop);
  expect(drop.preventDefault).toHaveBeenCalled();expect(second).toHaveBeenCalledOnce();expect(onError).toHaveBeenCalledOnce();
});
