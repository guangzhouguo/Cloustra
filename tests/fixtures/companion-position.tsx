import {FixtureToolWindows} from './tool-window-provider';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {FloatingUw} from '../../src/client/UwWorkspace';
import {useMobileViewport} from '../../src/client/mobile';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
function Fixture(){
  useMobileViewport();
  return <div className="workspace-shell"><nav className="application-rail">云舱</nav><div className="workspace-body"><div className="app application-workspace"><main className="main"><header className="topbar">会话</header><div className="main-body" style={{flex:1}}>消息</div><footer className="codex-composer-wrap"><textarea aria-label="发送消息"/></footer><FloatingUw detail={null} active ready={false} onSelectSession={()=>{document.body.dataset.selection='requested';}}/></main></div></div></div>;
}
createRoot(document.getElementById('root')!).render(<FixtureToolWindows>{<Fixture/>}</FixtureToolWindows>);
