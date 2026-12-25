import {uiText} from '../language';
import {useEffect, useState} from 'react';
import {Icon} from '../icons';
import {personalNames} from '../../shared/personal/domain';
import Ledger from './Ledger';
import Reminders from './Reminders';
import Claims from './Claims';
import Yearbook from './Yearbook';
import type {AppProps} from './ui';
import './personal.css';
const apps = {ledger: Ledger, reminders: Reminders, claims: Claims, yearbook: Yearbook};
export default function PersonalApp({area, ready, active, onBack}: AppProps) {
  const [generation, setGeneration] = useState(0),
    App = apps[area];
  useEffect(() => {
    const changed = () => setGeneration((n) => n + 1);
    window.addEventListener('personal-archive-changed', changed);
    return () => window.removeEventListener('personal-archive-changed', changed);
  }, []);
  return (
    <main className={'application-center personal-app pa-' + area} aria-label={personalNames[area]}>
      <div className="pa-wrap">
        <header className="pa-header">
          <button className="pa-back" onClick={onBack}>
            <Icon name="chevron" size={14} />{uiText('小镇集市')}</button>
          <h1>{personalNames[area]}</h1>
        </header>
        {!ready ? (
          <p role="status">{uiText('所选主机已断开，连接后可读取个人档案。')}</p>
        ) : (
          active && <App key={generation} ready={ready} />
        )}
      </div>
    </main>
  );
}
