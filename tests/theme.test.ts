import {afterEach, describe, expect, it, vi} from 'vitest';
import {applyTheme, readInterfaceTheme, readTownScenery, saveTownScenery, readTheme, resolveTheme, saveTheme, THEME_STORAGE_KEY} from '../src/client/theme';

afterEach(()=>vi.unstubAllGlobals());
describe('theme preference',()=>{
  it('respects an explicit choice before the system appearance',()=>{
    expect(resolveTheme('light',true)).toBe('light');
    expect(resolveTheme('dark',false)).toBe('dark');
    expect(resolveTheme('invalid',true)).toBe('dark');
    expect(resolveTheme(null,false)).toBe('light');
  });
  it('retains the selected appearance for a later page load',()=>{
    const values=new Map<string,string>();
    vi.stubGlobal('localStorage',{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)});
    vi.stubGlobal('matchMedia',()=>({matches:true}));
    expect(readTheme()).toBe('dark');
    saveTheme('light');
    expect(values.get(THEME_STORAGE_KEY)).toBe('light');
    expect(readTheme()).toBe('light');
  });
  it('still permits switching when browser storage is unavailable',()=>{
    vi.stubGlobal('localStorage',{getItem:()=>{throw new Error('blocked');},setItem:()=>{throw new Error('blocked');}});
    vi.stubGlobal('matchMedia',()=>({matches:false}));
    expect(readTheme()).toBe('light');
    expect(()=>saveTheme('dark')).not.toThrow();
  });
  it('migrates old layout preferences to classic without changing a saved street',()=>{
    const prefs = new Map<string,string>();
    vi.stubGlobal('localStorage',{getItem:(key:string)=>prefs.get(key)??null,setItem:(key:string,value:string)=>prefs.set(key,value)});
    expect(readInterfaceTheme()).toBe('classic');
    expect(readTownScenery()).toBe('river');
    saveTownScenery('forest');
    for(const old of ['guo','navigator','classic']){
      prefs.set('mac-butler.interface-theme',old);
      expect(readInterfaceTheme()).toBe('classic');
      expect(readTownScenery()).toBe('forest');
    }
  });
  it('updates both the interface and the mobile browser color',()=>{
    const dataset:Record<string,string>={},setAttribute=vi.fn();
    vi.stubGlobal('document',{documentElement:{dataset},querySelector:()=>({setAttribute})});
    applyTheme('dark','forest');
    expect(dataset.townScenery).toBe('forest');
    expect(dataset.theme).toBe('dark');
    expect(setAttribute).toHaveBeenLastCalledWith('content','#15181e');
    applyTheme('light','square');
    expect(dataset.townScenery).toBe('square');
    expect(dataset.theme).toBe('light');
    expect(setAttribute).toHaveBeenLastCalledWith('content','#f5f6f8');
  });
});
