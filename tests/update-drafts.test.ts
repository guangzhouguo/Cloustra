import {it,expect} from 'vitest';
import {CodexDrafts} from '../src/client/codex-sync';

it('keeps unsent text on its original sessions, never snapshots pending submissions or file uploads',()=>{
 const drafts=new CodexDrafts();
 drafts.edit('a','one\n');drafts.edit('b',' two ');
 expect(drafts.updateTexts()).toEqual([['a','one\n'],['b',' two ']]);
 const submission=drafts.begin('a','request');
 expect(drafts.updateTexts()).toBeNull();
 drafts.present(submission);
 expect(drafts.updateTexts()).toBeNull();
 drafts.discard('a');
 expect(drafts.updateTexts()).toEqual([['b',' two ']]);
 drafts.beginFileUpload('b',{id:'doc',name:'test.txt'});
 expect(drafts.updateTexts()).toBeNull();
});
