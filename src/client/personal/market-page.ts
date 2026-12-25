import {isPersonalArea, personalNames, type PersonalArea} from '../../shared/personal/domain';
export type MarketPage = 'catalog' | 'manage' | 'files' | 'extensions' | 'itinerary' | 'collections' | 'douyin' | PersonalArea;
export const marketKeys = ['trip', 'douyin', 'collections', ...Object.keys(personalNames)];
export function marketFrom(query: URLSearchParams): MarketPage {
  for (const key of Object.keys(personalNames)) if (query.get(key) === '1' && isPersonalArea(key)) return key;
  return query.get('collections') === '1'
    ? 'collections'
    : query.get('douyin') === '1'
      ? 'douyin'
      : query.get('trip') === '1'
        ? 'itinerary'
        : 'catalog';
}
