import {expect,it} from 'vitest';
import {pdfBlockEdit} from '../src/client/PdfContentEditor';
import type {UwDocumentBlock} from '../src/shared/uw-documents';
const block:UwDocumentBlock={id:'block-0',text:'原文',fontSize:12,rect:{x:.1,y:.2,width:.5,height:.1}};
it('preserves staged text and geometry when editing another field in the same PDF block',()=>{
  const text=pdfBlockEdit(1,block,[],{text:'修改'});
  const move=pdfBlockEdit(1,block,[text],{rect:{...block.rect,x:.2}});
  expect(move).toMatchObject({page:1,type:'replaceText',blockId:'block-0',text:'修改',fontSize:12,rect:{x:.2}});
  expect(pdfBlockEdit(2,block,[move],{fontSize:10})).toMatchObject({page:2,text:'原文',fontSize:10,rect:{x:.1}});
  expect(block.text).toBe('原文');
});
