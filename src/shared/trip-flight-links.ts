// The international storefront publishes airport-to-airport one-way deals.
// Keep saved links and anonymous backend requests on the exact same allowlist.
export const fareCurrencies=['USD','EUR','GBP','HKD','JPY','SGD','AUD','CAD','KRW','NZD','THB','CHF'] as const;
export function globalFareLink(value:string){
  const match=/^https:\/\/www\.trip\.com\/flights\/airport-([a-z]{3})-([a-z]{3})\/\?curr=([A-Z]{3})$/u.exec(value);
  return !!match&&match[1]!==match[2]&&fareCurrencies.some(c=>c===match[3]);
}
