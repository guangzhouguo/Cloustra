import {useState} from 'react';
import {changeInterfaceLanguage, uiText, useInterfaceLanguage} from './language';

export function LanguagePicker() {
  const language = useInterfaceLanguage();
  const [error, setError] = useState(false);
  const label = language === 'en' ? 'Language' : '界面语言';
  return <label className="language-picker">
    <span>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>
      </svg>
      {label}
    </span>
    <select aria-label={label} value={language} onChange={event => {
      void changeInterfaceLanguage(event.target.value).then(ok => setError(!ok));
    }}>
      <option lang={language} value="zh-CN">{uiText('简体中文')}</option>
      <option lang="en" value="en">English</option>
    </select>
    {error && <small role="alert">{uiText('英文界面加载失败，请重试。')}</small>}
  </label>;
}
