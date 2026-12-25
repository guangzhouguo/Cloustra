import {FixtureToolWindows} from './tool-window-provider';
import '../../src/client/tablet.css';
import {useMobileViewport} from '../../src/client/mobile';
import {setToken} from '../../src/client/api';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {UwDocumentHost} from '../../src/client/UwDocumentEditor';
import {openUwDocument} from '../../src/client/uw-document-client';
setToken('isolated-ink-fixture');
const thread='11111111-1111-4111-8111-111111111111',id=new URLSearchParams(location.search).get('document')??'22222222-2222-4222-8222-222222222222';
function Fixture(){useMobileViewport();return <><button onClick={()=>openUwDocument(thread,{documentId:id})}>打开笔记</button><UwDocumentHost threadId={thread} sessionTitle="iPad 手写测试"/></>;}
createRoot(document.getElementById('root')!).render(<FixtureToolWindows>{<Fixture/>}</FixtureToolWindows>);
