import {expect,it} from 'vitest';
import {applySessionSync} from '../src/client/session-sync';
import {CodexDrafts} from '../src/client/codex-sync';
import type {SessionDetail} from '../src/shared/types';
it('requires the declared managed provider when applying a main-session snapshot',()=>{const detail={session:{id:'main',provider:'deepseek'},items:[]} as unknown as SessionDetail;expect(()=>applySessionSync(null,{type:'snapshot',cursor:'one',detail},'main')).toThrow();expect(applySessionSync(null,{type:'snapshot',cursor:'one',detail},'main','deepseek').detail.session.provider).toBe('deepseek');});
it('clears only the acknowledged managed draft and preserves a new edit',()=>{const drafts=new CodexDrafts();drafts.edit('main','first');const attempt=drafts.begin('main','request');drafts.edit('main','second');drafts.acceptStored(attempt,{requestId:'request',received:true});expect(drafts.get('main').text).toBe('second');expect(drafts.get('main').pending).toBe(false);});
