import {expect,it} from 'vitest';
import {fareTerms} from '../src/server/travel/fare-terms';
import {coversCheckedBag,partySupplement} from '../src/shared/trip-charges';

it('accepts explicit per-piece checked limits but rejects combined weights or competing baggage terms',()=>{
  const yes=fareTerms(['已含全部税费','含托运行李 2 件（每件不超过 23 公斤）']);
  expect(yes).toEqual({taxIncluded:true,bag:'含托运 2 件 23 公斤'});
  expect(coversCheckedBag(yes.bag)).toBe(true);
  expect(fareTerms(['Includes all taxes and fees','1 checked bag included (20 kg each)'])).toEqual({taxIncluded:true,bag:'含托运 1 件 20 公斤'});
  for(const terms of [['含免费托运 2 件共 30kg'],['托运另付'],['含免费托运2件，每件20kg','无免费托运'],['2 checked bags included (30 kg total)'],['手提 1 件 20kg']])
    expect(coversCheckedBag(fareTerms(terms).bag)).toBe(false);
  expect(fareTerms(['已含全部税费','机建燃油另计']).taxIncluded).toBeUndefined();
});
it('only converts explicitly entered two-decimal unit fares into party totals once',()=>{
  expect(partySupplement('89.10',4)).toBe(356.4);
  expect(partySupplement('0.29',3)).toBe(.87);
  expect(partySupplement('0',4)).toBe(0);
  for(const v of ['','-1','1e3','0.001','Infinity','10000000'])expect(partySupplement(v,4)).toBeUndefined();
  expect(partySupplement('1',0)).toBeUndefined();
});
