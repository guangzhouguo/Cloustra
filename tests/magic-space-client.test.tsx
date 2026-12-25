import { describe,it,expect,vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { UwDocument } from '../src/shared/uw-documents';
import { MagicSpaceCard } from '../src/client/MagicSpace';
import { addToMagicSpace,groupMagicSpace,magicLatestDocument,readMagicSpaceTransfer,validateMagicSpace,changeMagicSpaceMembership } from '../src/client/magic-space-client';
import { UwPdfCards,pdfSourceSignature } from '../src/client/UwWorkspace';
import type { SessionItem } from '../src/shared/types';

const document=(overrides:Partial<UwDocument>={}):UwDocument=>({id:'old',threadId:'thread',name:'图.png',kind:'image',pageCount:1,revision:1,sourcePath:'/tmp/private/file.png',sourceKey:'source',latestSourceId:'new',updatedAt:'2026-10-11T01:00:00Z',downloadUrl:'/api/uw/codex/sessions/thread/documents/old/download?revision=1',...overrides});
describe('Magic Space session collection',()=>{
  it('follows the latest source identity even when an older snapshot has more recent annotations',()=>{
    const old=document({updatedAt:'2026-10-11T09:00:00Z',revision:3}),latest=document({id:'new',revision:0,updatedAt:'2026-10-11T02:00:00Z'});
    const [group]=groupMagicSpace([old,latest]);expect(group.latest.id).toBe('new');expect(group.history).toEqual([old]);
    expect(old.revision).toBe(3);expect(groupMagicSpace([old,latest,document({id:'separate',sourceKey:'other',latestSourceId:'separate'})])).toHaveLength(2);
  });
  it('rejects a foreign session and malformed or duplicate results instead of replacing the collection',()=>{
    expect(validateMagicSpace({items:[document()]},'thread')).toHaveLength(1);
    for(const value of [null,{}, {items:[document({threadId:'another'})]}, {items:[document(),document()]}])expect(()=>validateMagicSpace(value,'thread')).toThrow();
  });
  it('finds only newer versions in the same source/session without changing the active draft',()=>{
    const current=document(),latest=document({id:'new',revision:0});
    expect(magicLatestDocument(current,[current,latest])).toBe(latest);expect(current.revision).toBe(1);
    expect(magicLatestDocument(current,[{...current,revision:2,latestSourceId:'old'}])?.revision).toBe(2);
    expect(magicLatestDocument(current,[current])).toBeNull();
    expect(magicLatestDocument(current,[document({id:'new',threadId:'other'})])).toBeNull();
  });
  it('accepts same-session drops while rejecting external URLs, malformed sources and foreign-session drags',()=>{
    const serialize=(source:unknown,threadId='thread')=>JSON.stringify({threadId,source});
    expect(readMagicSpaceTransfer(serialize({path:'/Users/某人/图.png'}),'thread')?.source).toEqual({path:'/Users/某人/图.png'});
    expect(readMagicSpaceTransfer(serialize({url:'/api/session-image/abc'}),'thread')?.open).toBe(true);
    for(const raw of ['invalid',serialize({url:'https://example.com/file'}),serialize({path:'x',url:'/api/x'}),serialize({documentId:'id'},'other'),serialize({path:'x\ncommand'}),serialize(null)])expect(readMagicSpaceTransfer(raw,'thread')).toBeNull();
  });
  it('keeps the originating session and editing intent in the add event',()=>{
    const dispatchEvent=vi.fn();vi.stubGlobal('window',{dispatchEvent});
    try{addToMagicSpace('original-thread',{documentId:'file'},{open:true,edit:true});expect(dispatchEvent.mock.calls[0][0].detail).toEqual({computer:'',threadId:'original-thread',source:{documentId:'file'},open:true,edit:true});}
    finally{vi.unstubAllGlobals();}
  });
  it('allows public file URLs for preview only, preserving the explicit add step',()=>{
    const raw=JSON.stringify({threadId:'thread',source:{url:'https://example.com/file.txt'}});
    expect(readMagicSpaceTransfer(raw,'thread',true)?.source).toEqual({url:'https://example.com/file.txt'});
    expect(readMagicSpaceTransfer(raw,'thread')).toBeNull();
    expect(readMagicSpaceTransfer(raw,'other',true)).toBeNull();
    expect(readMagicSpaceTransfer(JSON.stringify({threadId:'thread',source:{url:'https://user:secret@example.com/file.txt'}}),'thread',true)).toBeNull();
  });
  it('uses a type icon for Office while preserving native format and history actions',()=>{
    const latest=document({id:'new',name:'讲解.pptx',kind:'pdf',originalKind:'pptx',revision:2});
    const html=renderToStaticMarkup(<MagicSpaceCard group={{key:'source',latest,history:[document()]}} onOpen={()=>{}}/>);
    expect(html).toContain('PowerPoint');expect(html).not.toContain('magic-space-format-note');expect(html).not.toContain('<img');expect(html).not.toContain('src="/api/');expect(html).toContain('更多操作');expect(html).not.toContain('uw-document-history-button');expect(html).not.toContain('href="/api/');expect(html).not.toContain('/tmp/private');
  });
  it('keeps removal out of the card and exposes the long-press/context menu accessibly',()=>{
    const group={key:'source',latest:document(),history:[]};
    const html=renderToStaticMarkup(<MagicSpaceCard group={group} onOpen={()=>{}} onRemove={()=>{}}/>);
    expect(html).toContain('aria-haspopup="menu"');expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('长按或右键');expect(html).not.toContain('magic-space-remove');expect(html).not.toContain('role="menuitem"');
  });
  it('removes membership only through the scoped endpoint and rejects foreign collections',async()=>{
    const post=vi.fn().mockResolvedValue({items:[]});
    expect(await changeMagicSpaceMembership('thread',document(),false,post)).toEqual([]);
    expect(post).toHaveBeenCalledWith('/api/uw/codex/sessions/thread/documents/old/membership?pages=true',{member:false});
    await expect(changeMagicSpaceMembership('other',document(),false,post)).rejects.toThrow();expect(post).toHaveBeenCalledTimes(1);
    post.mockResolvedValue({items:[document({threadId:'other'})]});
    await expect(changeMagicSpaceMembership('thread',document(),false,post)).rejects.toThrow();
  });
  it('renders a compact Office session card without a second import action',()=>{
    const html=renderToStaticMarkup(<UwPdfCards threadId="thread" items={[{id:'a',kind:'docx',sourceItemId:'item',name:'说明.docx',sourceLabel:'说明.docx',pageCount:8,pages:[{page:1,url:'/api/uw/pdf/a/page/1'}],originalUrl:'/api/uw/pdf/a/original'}]} onOpen={()=>{}}/>);
    expect(html).toContain('Word');expect(html).toContain('8 页');expect(html).toContain('draggable="true"');expect(html).not.toContain('将 说明.docx 加入 Magic Space');
    expect(pdfSourceSignature([{id:'one',role:'assistant',text:'[说明](/tmp/说明.docx)'} as SessionItem])).toContain('one');
  });
});
