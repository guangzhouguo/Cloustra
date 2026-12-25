import type { Mermaid } from 'mermaid';

export interface MessageDiagramImage { url: string; width: number; height: number }

let library: Promise<Mermaid> | undefined;
let nextId = 0;
const cache = new Map<string, Promise<MessageDiagramImage>>();

async function mermaidLibrary() {
  if (!library) library = import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', htmlLabels: false,
      suppressErrorRendering: true, maxTextSize: 30_000, maxEdges: 300, markdownAutoWrap: false,
      // A synced message cannot override the host's security or inject CSS/config.
      secure: Object.keys(mermaid.mermaidAPI.defaultConfig),
      theme: 'base', fontFamily: 'system-ui, -apple-system, sans-serif',
      themeVariables: {
        primaryColor: '#eef4ef', primaryTextColor: '#253e34', primaryBorderColor: '#aac4b7',
        lineColor: '#59766a', secondaryColor: '#f5f6f0', tertiaryColor: '#f7faf6',
        edgeLabelBackground: '#f8faf7', fontSize: '16px',
      },
      flowchart: { useMaxWidth: true, padding: 16, nodeSpacing: 24, rankSpacing: 44 },
    });
    return mermaid;
  }).catch(error => { library = undefined; throw error; });
  return library;
}

async function draw(source: string): Promise<MessageDiagramImage> {
  if (!source.trim() || source.length > 30_000) throw new Error('Diagram size is unsupported');
  // These diagrams are display-only. Never fetch images, fonts or styles from a
  // message while Mermaid is measuring its temporary DOM. Ordinary <br> labels
  // are supported; other HTML and externally styled/image nodes use the source fallback.
  const withoutBreaks = source.replace(/<br\s*\/?\s*>/gi, '');
  if (/<\/?[a-z][^>]*>/i.test(withoutBreaks)
    || /\bimg\s*:|url\s*\(|@import/i.test(source)
    || /(?:^|[;\n])\s*(?:style|classDef|linkStyle)\b[^\n]*[\\@]/i.test(source)) {
    throw new Error('External diagram content is unsupported');
  }
  const mermaid = await mermaidLibrary();
  const container = document.createElement('div');
  container.setAttribute('aria-hidden', 'true');
  Object.assign(container.style, { position: 'fixed', left: '-100000px', top: '0', width: '1200px', visibility: 'hidden', pointerEvents: 'none' });
  document.body.append(container);
  try {
    const { svg } = await mermaid.render(`message-diagram-${++nextId}`, source, container);
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    const viewBox = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
    if (root.localName !== 'svg' || !viewBox || viewBox.length !== 4
      || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) throw new Error('Invalid diagram');
    // Render as an image, not active inline SVG: no script, click handlers or
    // external resources can run in the conversation or the enlarged preview.
    root.setAttribute('width', String(viewBox[2]));
    root.setAttribute('height', String(viewBox[3]));
    root.removeAttribute('style');
    root.querySelectorAll('script,foreignObject,image,iframe').forEach(element => element.remove());
    root.querySelectorAll('*').forEach(element => {
      for (const attribute of [...element.attributes]) {
        if (/^on/i.test(attribute.name) || /^(?:xlink:)?href$/i.test(attribute.name) && !attribute.value.startsWith('#')) element.removeAttribute(attribute.name);
      }
    });
    return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`, width: viewBox[2], height: viewBox[3] };
  } finally { container.remove(); }
}

export function renderMessageDiagram(source: string): Promise<MessageDiagramImage> {
  const existing = cache.get(source);
  if (existing) { cache.delete(source); cache.set(source, existing); return existing; }
  const pending = draw(source).catch(error => { if (cache.get(source) === pending) cache.delete(source); throw error; });
  cache.set(source, pending);
  // Do not retain an entire conversation's diagrams indefinitely.
  while (cache.size > 24) cache.delete(cache.keys().next().value!);
  return pending;
}
