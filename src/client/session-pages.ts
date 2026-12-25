import type { SessionPage } from '../shared/types';
import { apiGet } from './api';
import { sessionListPath, type ArchivedFilter, type LocalApplicationId } from './application-routing';

export async function readSessionPrefix(search: string, count: number, signal?: AbortSignal, app?: LocalApplicationId, archived: ArchivedFilter = 'all'): Promise<SessionPage> {
  let offset = 0;
  let result: SessionPage;
  const items: SessionPage['items'] = [];
  const seen = new Set<string>();
  do {
    const limit = Math.min(200, Math.max(1, count - offset));
    result = await apiGet<SessionPage>(sessionListPath(search, offset, limit, app, archived), signal);
    for (const item of result.items) {
      if (!seen.has(item.id)) { seen.add(item.id); items.push(item); }
    }
    offset += result.items.length;
    if (result.items.length === 0) break;
  } while (offset < count && offset < result.total);
  return { ...result, items, offset: 0, limit: items.length };
}
