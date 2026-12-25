import {setPairedRoomScope} from '../../src/client/computer-scope';
import {openFilePreview} from '../../src/client/file-preview-client';
import {SessionFileLocation} from '../../src/client/SessionFileLocation';
import {FixtureToolWindows} from './tool-window-provider';
import {setToken,setAccessMode,clearAccess,cancelRemoteTransfers} from '../../src/client/api';
import {documentReadCache} from '../../src/client/document-read-cache';
import {pendingRemoteMutations} from '../../src/client/remote-mutation-journal';
import {Fragment,StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {UwConversation} from '../../src/client/UwWorkspace';
import {FilePreviewHost} from '../../src/client/FilePreview';
import {UwDocumentHost} from '../../src/client/UwDocumentEditor';
import {MagicSpaceCard} from '../../src/client/MagicSpace';
import {openUwDocument,UwDocumentScope} from '../../src/client/uw-document-client';
import {MessageContent} from '../../src/client/message-content';
import {MarkdownFileContent} from '../../src/client/MarkdownFileContent';
import type {SessionDetail} from '../../src/shared/types';
import type {UwDocument} from '../../src/shared/uw-documents';
import '../../src/client/styles.css';
const params=new URLSearchParams(location.search),computer=params.get('computer'),mobileMedia=params.has('mobile-media'),webLinks=params.has('web-links'),textPreview=params.get('text-preview'),receiptCheck=params.has('receipt-check'),sourceLink=params.get('source-link');
const pdfLinks=params.has('pdf-citations'),markdownCitations=params.has('markdown-citations');
// Published builds run effects once. The public mutation journal deliberately
// rejects duplicate unresolved writes, including development StrictMode probes.
const FixtureMode=webLinks||receiptCheck||pdfLinks?Fragment:StrictMode;
if(receiptCheck)window.addEventListener('fixture-room-preview',e=>{
 const {threadId,url}=(e as CustomEvent).detail;
 setPairedRoomScope(true);
 openFilePreview(threadId,{url});
});
if(computer)history.replaceState(null,'',computer+'/');
setToken('session-preview-test');
(window as any).revokePreviewAccess=clearAccess;
(window as any).suspendPreviewAccess=cancelRemoteTransfers;
(window as any).clearPreviewCache=()=>documentReadCache.clear();
if(webLinks||receiptCheck||pdfLinks&&computer){setAccessMode('public');(window as any).linkFixture={pending:pendingRemoteMutations};}
const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
const doc:UwDocument={id,threadId:thread,name:'report.pdf',kind:'pdf',pageCount:1,revision:2,sourcePath:'/tmp/report.pdf',sourceKey:'asset',latestSourceId:id,downloadUrl:`/api/uw/codex/sessions/${thread}/documents/${id}/download?revision=2`,marks:[],comments:[]};
const detail={session:{id:thread,provider:'codex',title:'预览回归',cwd:'/tmp'},items:[{id:'answer',role:'assistant',kind:'agentMessage',assistantPhase:'final',timestamp:null,text:'已按批注修改。\n\n[report.pdf](/tmp/report.pdf)\n\n仍为原文件。'}]} as SessionDetail;
const directory='/Users/demo/Developer/mac-butler-merged-build';
const linkText='| 入口 | 用途 |\n| --- | --- |\n| [Release v1.0.0](https://github.com/example/project/releases/tag/v1.0.0) | 用户下载安装包的位置 |\n| [源码 README](https://github.com/example/project/blob/main/README.md) | 查看源码页面 |\n| [说明网页](https://example.test/docs/v2.3.4) | 查看帮助 |\n| [下载报告](https://example.test/report.pdf) | 下载或预览文件 |';
const mediaText=`| 目录或文件 | 用途 |\n| --- | --- |\n| \`${directory}\` | 提前构建、检查合并版的准备目录。 |\n| [开发目录](</Users/demo/Developer/workspace>) | 日常工作目录 |\n| [阅读报告](</tmp/report.pdf>) | 文件仍可点击预览 |\n\n![示例图片](/tmp/chart.png)`;
const citationText='请参考 [本地 PDF，第 19 页](file:///tmp/report%20draft.pdf#page=19)、[云端 PDF，第 20 页](https://arxiv.org/pdf/2401.01234#page=20) 和 [云端 PDF，第 19 页](https://arxiv.org/pdf/2401.01234#page=19)。';
createRoot(document.getElementById('root')!).render(<FixtureToolWindows><SessionFileLocation/>{<FixtureMode><main style={{maxWidth:720,margin:'20px auto',padding:16}}>{pdfLinks?<UwDocumentScope value={thread}>{markdownCitations?<MarkdownFileContent text={citationText}/>:<MessageContent text={citationText}/>}</UwDocumentScope>:sourceLink?<UwDocumentScope value={thread}><MessageContent text={'[service.ts:224](<'+sourceLink+'>)'}/></UwDocumentScope>:textPreview?<UwDocumentScope value={thread}><MessageContent text={"[打开文本](/tmp/SKILL."+textPreview+")"}/></UwDocumentScope>:webLinks?<UwDocumentScope value={thread}><MessageContent text={linkText}/></UwDocumentScope>:mobileMedia?<UwDocumentScope.Provider value={thread}><MessageContent text={mediaText} images={[{id:'fixture',name:'示例图片',sourceUrl:'/tmp/chart.png',url:'/api/session-images/fixture'}]}/></UwDocumentScope.Provider>:<><UwConversation detail={detail} active/><aside aria-label="Magic Space 测试入口"><MagicSpaceCard group={{key:'asset',latest:doc,history:[]}} onOpen={(value,followSource)=>openUwDocument(thread,{documentId:value.id},{followSource})}/></aside></>}<FilePreviewHost threadId={thread} sessionTitle="预览回归"/><UwDocumentHost threadId={thread} sessionTitle="预览回归"/></main></FixtureMode>}</FixtureToolWindows>);
