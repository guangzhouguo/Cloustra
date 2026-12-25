import {createRoot} from 'react-dom/client';
import {ThemeProvider,ThemeToggle} from '../../src/client/ThemeToggle';
import '../../src/client/styles.css';
import '../../src/client/conversation.css';
import '../../src/client/codex-interactions.css';
import '../../src/client/synced-images.css';
import '../../src/client/uw.css';
import '../../src/client/theme.css';

createRoot(document.getElementById('root')!).render(<ThemeProvider>
  <ThemeToggle/>
  <div className="workspace-shell">
    <nav className="application-rail"><button className="application-button active">项目</button></nav>
    <div className="workspace-body"><div className="app application-workspace">
      <aside className="sidebar"><button className="codex-thread-row selected">当前会话</button><button className="button">会话设置</button></aside>
      <main className="main">
        <header className="topbar">项目与聊天</header>
        <div className="main-body"><div className="session-history synced-conversation">
          <article className="message user"><div className="message-content"><div className="message-bubble">测试消息</div></div></article>
          <button className="synced-image-thumbnail">图片预览</button>
        </div></div>
        <div className="codex-controls"><button className="button">待处理事项</button></div>
        <section className="codex-composer-wrap"><form className="composer codex-composer"><textarea aria-label="消息"/><button type="button" className="button">发送</button></form></section>
        <button className="uw-bubble">UW</button>
      </main>
    </div></div>
  </div>
</ThemeProvider>);
