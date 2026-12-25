import type {BrowserSearchProvider, BrowserSearchResult, BrowserSnapshot} from '../../shared/browser.js';
import {googlePageKind,googleSearchOrigin} from './google.js';

export const searchProviders = ['google', 'bing'] as const;
export const searchProviderNames = {google: 'Google', bing: 'Bing'};
export function searchUrl(provider: BrowserSearchProvider, query: string): string {
  const encoded = encodeURIComponent(query);
  return provider === 'google' ? `https://www.google.com/search?q=${encoded}&hl=zh-CN`
    : `https://www.bing.com/search?q=${encoded}&format=rss`;
}

function destination(value: string): string | null {
  try {
    let url = new URL(value.trim().replace(/&amp;/g, '&'));
    if (googleSearchOrigin(url) && url.pathname === '/url') {
      url = new URL(url.searchParams.get('q') || url.searchParams.get('url') || '');
    }
    // Modern Google results may carry an opaque /goto token. Keep the observed
    // redirect as a lead; only navigating it can establish its real destination.
    if(googleSearchOrigin(url)&&url.pathname==='/goto'&&url.searchParams.get('url')?.trim()&&url.href.length<=4096)return url.href;
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (googleSearchOrigin(url)||['accounts.google.com', 'consent.google.com', 'policies.google.com', 'support.google.com', 'www.bing.com', 'cn.bing.com', 'go.microsoft.com'].includes(url.hostname)) return null;
    if (url.href.length > 4096) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (/^utm_/i.test(key) || ['gclid','fbclid','msclkid'].includes(key)) url.searchParams.delete(key);
    return url.href;
  } catch { return null; }
}

/** Search pages supply leads. They never supply actionable page-element IDs. */
export function searchResults(provider: BrowserSearchProvider, snapshot: BrowserSnapshot): BrowserSearchResult[] {
  const page = new URL(snapshot.url);
  if (provider === 'google' && googlePageKind(snapshot.url)!=='results') return [];
  if (provider === 'bing' && (!['www.bing.com', 'cn.bing.com'].includes(page.hostname) || page.pathname !== '/search')) return [];
  const entries: Array<{title: string; url: string}> = [];
  if (provider === 'google') {
    for (const element of snapshot.elements) if (element.kind === 'link' && element.href) entries.push({title:element.label, url:element.href});
  } else {
    // Chrome's XML viewer inserts spaces inside rendered tag delimiters.
    for (const match of snapshot.text.matchAll(/<item\s*>([\s\S]*?)<\/item\s*>/gi)) {
      const title = /<title\s*>([\s\S]*?)<\/title\s*>/i.exec(match[1])?.[1]?.trim();
      const url = /<link\s*>([\s\S]*?)<\/link\s*>/i.exec(match[1])?.[1]?.trim();
      if (title && url) entries.push({title, url});
    }
  }
  const found = new Map<string, BrowserSearchResult>();
  for (const entry of entries) {
    const url = destination(entry.url);
    if (!url || !entry.title.trim() || found.has(url)) continue;
    found.set(url, {title:entry.title.trim().slice(0,300), url, providers:[provider]});
    if (found.size >= 12) break;
  }
  return [...found.values()];
}

export function mergeSearchResults(groups: BrowserSearchResult[][]): BrowserSearchResult[] {
  const found = new Map<string, BrowserSearchResult>();
  // Interleave provider rankings so either source can contribute early results.
  for (let index = 0; index < 12; index++) for (const group of groups) {
    const result = group[index];
    if (!result) continue;
    const prior = found.get(result.url);
    if (prior) prior.providers = [...new Set([...prior.providers,...result.providers])];
    else found.set(result.url, {...result,providers:[...result.providers]});
  }
  return [...found.values()].slice(0,20);
}
