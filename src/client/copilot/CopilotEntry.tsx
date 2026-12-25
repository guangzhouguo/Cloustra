import {uiText} from '../language';
import { createPortal } from 'react-dom';
import { lazy, Suspense, useState } from 'react';
import { useAccountDevices } from '../AccountDevices';
import { useMobileAccess } from '../MobileAccess';
import { computerStorageKey } from '../computer-scope';
import { Icon } from '../icons';
import './copilot-entry.css';

const Copilot = lazy(() => import('./Copilot').then((module) => ({ default: module.Copilot })));

export function CopilotEntry({
  sessionId,
  onOpenSession,
  rail,
  open,
  onOpenChange,
}: {
  rail?: HTMLElement | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId?: string;
  onOpenSession: (id: string) => void;
}) {
  const access = useMobileAccess(),
    account = useAccountDevices();
  const [instance] = useState(() => crypto.randomUUID());
  if (access.scope === 'collaboration-rooms') return null;
  const scope = computerStorageKey(
    'copilot:' + JSON.stringify([account?.session.id ?? instance, account?.hostId ?? null]),
  );
  const trigger = (className: string) => (
    <button
      type="button"
      className={className}
      aria-label={uiText('打开小舱')}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => onOpenChange(true)}
    >
      <Icon name="chat" size={18} />
      <span>{uiText('小舱')}</span>
    </button>
  );
  return (
    <>
      {rail && createPortal(trigger('application-button copilot-rail-button'), rail)}
      {rail === undefined && (
        <>
          {trigger('copilot-entry copilot-standalone-desktop')}
          <details className="copilot-standalone-menu">
            <summary>{uiText('会话工具')}</summary>
            <button
              type="button"
              aria-label={uiText('打开小舱')}
              aria-haspopup="dialog"
              onClick={(event) => {
                event.currentTarget.closest('details')?.removeAttribute('open');
                onOpenChange(true);
              }}
            >{uiText('小舱')}</button>
          </details>
        </>
      )}
      {open && (
        <Suspense
          fallback={
            <div role="status" className="copilot-opening">{uiText('正在打开小舱…')}</div>
          }
        >
          <Copilot
            key={scope}
            scope={scope}
            sessionId={sessionId}
            onOpenSession={onOpenSession}
            onClose={() => onOpenChange(false)}
          />
        </Suspense>
      )}
    </>
  );
}
