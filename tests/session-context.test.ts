import {expect,it} from 'vitest';
import {importAgents} from '../src/shared/agent-workspace';
import {guideInstructions,productHelp} from '../src/shared/product-guide';
import {codexTurnInput,guideDelivery,sessionReference,sessionTurn} from '../src/server/session-context';

it('requires a knowledge delivery policy for every provider, including providers without a dedicated instruction channel',()=>{
 expect(Object.keys(guideDelivery).sort()).toEqual([...importAgents].sort());
 expect(guideDelivery.antigravity).toBe('no-instructions');
});
it.each(importAgents)('keeps %s session identity, original input and public product context separate',agent=>{
 const text='你知道Mspace吗 (fixture-private)',images=['/image-fixture.png'];
 const turn=sessionTurn(agent,'session-fixture','input-fixture',text,images);
 expect(turn).toMatchObject({agent,sessionId:'session-fixture',requestId:'input-fixture',input:{text,images}});
 expect(turn.guide.instructions).toBe(guideInstructions);
 expect(turn.guide.topics.map(t=>t.id)).toEqual(['mspace']);
 expect(sessionReference(turn.guide)).toContain(productHelp({query:'Magic Space'}).topics[0].description);
 expect(sessionReference(turn.guide)).not.toMatch(/fixture|你知道|butler_credentials_list/);
 expect(sessionTurn(agent,'other','second','Hello').guide.topics).toEqual([]);
 expect(sessionTurn(agent,'other','next','如何交还Agent').guide.topics.map(t=>t.id)).toEqual(['browser']);
 expect(sessionTurn(agent,'other','third','Accounts and keys').guide.topics.map(t=>t.id)).toEqual(['vault']);
});
it('keeps an image-only input image-only, without creating a synthetic text turn',()=>{
 expect(codexTurnInput(sessionTurn('codex','id','request','',['photo']))).toEqual([{type:'localImage',path:'photo'}]);
});

it.each(importAgents)('selects the same bilingual public definitions for %s without passing private text',agent=>{
 const text='fixture-private 帮我用云舱浏览器打开 Agent task page，再回到协作楼。';
 const turn=sessionTurn(agent,'private-id','request-id',text);
 const reference=sessionReference(turn.guide);
 expect(turn.input.text).toBe(text);
 expect(turn.guide.topics.map(t=>t.id)).toEqual(['browser','collaboration']);
 expect(reference).toContain('cloustra_browser_open');
 expect(reference).toContain('cloustra-task-browser.mjs');
 expect(reference).toContain('Collaboration (协作楼)');
 expect(reference).toContain('与其他设备和参与者协作');
 expect(reference).not.toMatch(/fixture-private|private-id|request-id|帮我用/);
});
