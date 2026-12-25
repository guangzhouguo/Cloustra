import {afterEach, describe, expect, it, vi} from 'vitest';

async function openPage(pathname: string, hash: string, appearance = '') {
  vi.resetModules();
  const location = {pathname, search: '', hash};
  const store = new Map([['draft', 'local conversation']]);
  const history = {state: null, replaceState: vi.fn()};
  const events = new EventTarget();
  vi.stubGlobal('document', {querySelector: () => ({content: appearance})});
  vi.stubGlobal('window', Object.assign(events, {location}));
  vi.stubGlobal('location', location);
  vi.stubGlobal('history', history);
  vi.stubGlobal('localStorage', {getItem: (key:string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value)});
  const view = await import('../src/client/android-workspace-view');
  view.restoreAndroidView();
  return {view, store, history};
}

afterEach(() => vi.unstubAllGlobals());

describe('Android device switching', () => {
  const entry = '/_cloustra/mobile-ui/';
  it.each(['system,river', 'light,forest', 'dark,square'])('restores %s before painting a new computer', async appearance => {
    const {view, store, history} = await openPage(entry, '#mobile-tab=discover', appearance);
    const [mode, scenery] = appearance.split(',');
    expect(view.readAndroidTab()).toBe('discover');
    expect(store.get('mac-butler.theme')).toBe(mode);
    expect(store.get('mac-butler.town-scenery')).toBe(scenery);
    expect(store.get('draft')).toBe('local conversation');
    expect(history.replaceState).toHaveBeenCalledWith(null, '', entry);
  });
  it.each(['#mobile-tab=town','#mobile-view=town,light,classic'])('restores the middle town tab from %s',async hash=>{
    const {view,history}=await openPage(entry,hash,'light,river');
    expect(view.readAndroidTab()).toBe('town');
    expect(history.replaceState).toHaveBeenCalledWith(null,'',entry);
  });
  it('leaves deep links intact and publishes only the phone palette', async () => {
    const {view, history} = await openPage(entry, '#invite=opaque', 'dark,forest');
    expect(history.replaceState).not.toHaveBeenCalled();
    const port = {postMessage:vi.fn()};
    const attach = (source:unknown) => window.dispatchEvent(Object.assign(new Event('message'), {
      source, data:'cloustra:appearance', ports:[port],
    }));
    attach(window);
    expect(port.postMessage).not.toHaveBeenCalled();
    attach(null);
    view.publishAndroidAppearance('system', 'square');
    expect(port.postMessage.mock.calls).toEqual([['dark,forest'], ['system,square']]);
  });
  it('sends only the selected language on the validated appearance port', async () => {
    const {view,store} = await openPage(entry, '', 'dark,forest');
    store.set('cloustra:language','en');
    const port = {postMessage:vi.fn()};
    window.dispatchEvent(Object.assign(new Event('message'), {source:null, data:'cloustra:appearance', ports:[port]}));
    view.publishAndroidLanguage('zh-CN');
    expect(port.postMessage.mock.calls).toEqual([['dark,forest'], ['language:en'], ['language:zh-CN']]);
  });
  it.each([['/', 'dark,square'], [entry,'dark,forest,extra']])('ignores misplaced or invalid palettes at %s', async (path, appearance) => {
    const {store} = await openPage(path, '', appearance);
    expect(store.size).toBe(1);
  });
  it.each([entry, '/computers/11111111-1111-4111-8111-111111111111' + entry])(
    'restores the tab and appearance on %s while preserving local conversation state', async pathname => {
      const {view, store, history} = await openPage(pathname, '#mobile-view=projects,dark,navigator');
      expect(view.readAndroidTab()).toBe('projects');
      expect(Object.fromEntries(store)).toEqual({
        draft: 'local conversation', 'mac-butler.theme': 'dark', 'mac-butler.interface-theme': 'navigator',
      });
      expect(history.replaceState).toHaveBeenCalledWith(null, '', pathname);
    }
  );
  it.each([
    ['/', '#mobile-view=projects,dark,navigator'],
    [entry, '#mobile-view=me,light,classic,workspaceSession=another'],
    [entry, '#invite=opaque'],
    ['/', '#mobile-tab=me'],
    [entry, '#mobile-tab=me,session=another'],
  ])('leaves unrelated routes and fragments alone', async (path, hash) => {
    const {view, store, history} = await openPage(path, hash);
    expect(view.readAndroidTab()).toBe('chats');
    expect(store.size).toBe(1);
    expect(history.replaceState).not.toHaveBeenCalled();
  });
});
