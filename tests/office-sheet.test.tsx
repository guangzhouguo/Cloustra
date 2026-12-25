import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {OfficeSheet} from '../src/client/OfficeSheet';
import {OfficeContentDraft} from '../src/client/office-content-client';
import type {UwOfficeContent} from '../src/shared/uw-documents';
import {isAllowedPublicRequest} from '../src/server/public-policy';
it('bounds mounted cells for a large workbook and restores a draft when jumping to its range',()=>{
  const content:UwOfficeContent={kind:'xlsx',revision:0,notice:'',sections:[{id:'sheet:1',title:'Sheet',blocks:Array.from({length:10000},(_,i)=>({id:`sheet:1:cell:A${i+1}`,address:`A${i+1}`,text:`value ${i+1}`}))}]};
  const draft=new OfficeContentDraft(content),block=content.sections[0].blocks[9000];draft.setText(block,'kept edit');
  const render=(row:number)=>renderToStaticMarkup(<OfficeSheet section={content.sections[0]} draft={draft} origin={{row,column:1}} disabled={false} onChange={()=>{}}/>);
  const first=render(1),later=render(9001);
  expect((first.match(/<input/g)??[]).length).toBeGreaterThan(0);
  expect((first.match(/<input/g)??[]).length).toBeLessThan(160);
  expect(first).not.toContain('kept edit');expect(later).toContain('kept edit');expect(draft.dirty).toBe(true);
});
it('exposes only the paired document native-save route, not arbitrary Office operations',()=>{
  const path='/api/uw/codex/sessions/111/documents/222/native';
  expect(isAllowedPublicRequest('POST',path)).toBe(true);
  for(const method of ['PUT','DELETE'])expect(isAllowedPublicRequest(method,path)).toBe(false);
  expect(isAllowedPublicRequest('POST',path+'/delete')).toBe(false);
});
