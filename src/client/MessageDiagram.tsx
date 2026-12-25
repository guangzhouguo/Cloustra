import {uiText} from './language';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { renderMessageDiagram, type MessageDiagramImage } from './message-diagram-renderer';
import './message-diagram.css';

function DiagramPreview({ image, onClose }: { image: MessageDiagramImage; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className="message-diagram-preview" aria-label={uiText('图表预览')}
    onClose={event => { if (!event.currentTarget.open) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <div className="message-diagram-preview-body">
      <div className="message-diagram-toolbar">
        <span>{uiText('图表')}</span>
        <button type="button" aria-label={uiText('缩小图表')} disabled={zoom <= 1} onClick={() => setZoom(value => Math.max(1, value - .5))}>−</button>
        <button type="button" aria-label={uiText('重置图表大小')} onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
        <button type="button" aria-label={uiText('放大图表')} disabled={zoom >= 4} onClick={() => setZoom(value => Math.min(4, value + .5))}>＋</button>
        <button type="button" autoFocus aria-label={uiText('关闭图表预览')} onClick={() => dialog.current?.close()}>×</button>
      </div>
      <div className="message-diagram-pan" tabIndex={0} aria-label={uiText('图表，可缩放和滚动')}>
        <div style={{ width: `${zoom * 100}%` }}><img src={image.url} alt={uiText('消息中的结构图')} width={image.width} height={image.height}/></div>
      </div>
    </div>
  </dialog>;
}

export function MessageDiagram({ source }: { source: string }) {
  const figure = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [result, setResult] = useState<{ source: string; image?: MessageDiagramImage; failed?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const current = result?.source === source ? result : undefined;
  useEffect(() => {
    if (!figure.current || !('IntersectionObserver' in window)) { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '300px' });
    observer.observe(figure.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setExpanded(false);
    if (!visible) return;
    let cancelled = false;
    // Wait for streamed text to settle rather than parsing every partial token.
    const timer = window.setTimeout(() => {
      void renderMessageDiagram(source).then(image => {
        if (!cancelled) setResult({ source, image });
      }).catch(() => { if (!cancelled) setResult({ source, failed: true }); });
    }, 200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [source, visible, attempt]);
  return <figure ref={figure} className="message-diagram" aria-label={uiText('消息图表')}>
    {current?.image ? <button type="button" className="message-diagram-open" aria-label={uiText('放大查看图表')} onClick={() => setExpanded(true)}>
      <img src={current.image.url} alt={uiText('消息中的结构图')} width={current.image.width} height={current.image.height}/>
    </button> : current?.failed ? <div className="message-diagram-placeholder"><span>{uiText('图表暂未显示')}</span><button type="button" onClick={() => { setResult(undefined); setAttempt(value => value + 1); }}>{uiText('重试')}</button></div>
      : <div className="message-diagram-placeholder" role="status"><span className="message-diagram-spinner" aria-hidden="true"/><span className="message-diagram-sr">{uiText('正在绘制图表')}</span></div>}
    <div className="message-diagram-footer"><details><summary>{uiText('查看源码')}</summary><pre><code>{source}</code></pre></details>
      {current?.image && <button type="button" onClick={() => setExpanded(true)}>{uiText('放大')}</button>}</div>
    {expanded && current?.image && createPortal(<DiagramPreview image={current.image} onClose={() => setExpanded(false)}/>, document.body)}
  </figure>;
}
