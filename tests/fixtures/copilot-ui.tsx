import '../../src/client/styles.css';
import '../../src/client/theme.css';
import '../../src/client/chen-appearance.css';
import { changeInterfaceLanguage, useInterfaceLanguage } from '../../src/client/language';
import { applyTheme } from '../../src/client/theme';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Copilot } from '../../src/client/copilot/Copilot';
declare global {
  interface Window {
    copilotTest: any;
  }
}
applyTheme('light', 'square');
window.copilotTest = { changeInterfaceLanguage, applyTheme, turns: [], voices: [], opened: [] };
function Fixture() {
  useInterfaceLanguage();
  const [open, setOpen] = useState(true),
    [scope, setScope] = useState('account-a'),
    [session, setSession] = useState<string | undefined>('session-one');
  window.copilotTest.setScope = setScope;
  window.copilotTest.setSession = setSession;
  return (
    <>
      <nav>
        <button onClick={() => setOpen(true)}>重开面板</button>
        <button onClick={() => setScope('account-b')}>切换账号</button>
        <button onClick={() => setScope('account-a')}>返回账号A</button>
        <button onClick={() => setSession('session-two')}>切换会话</button>
      </nav>
      {open && (
        <Copilot
          scope={scope}
          sessionId={session}
          onClose={() => setOpen(false)}
          onOpenSession={(id) => {
            window.copilotTest.opened.push(id);
            setSession(id);
          }}
        />
      )}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
