import {strict as assert} from 'node:assert';
import {cp, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {build} from 'vite';
import {officeAssetHeaders} from '../../../src/server/office-assets.ts';
import {paintAssetHeaders} from '../../../src/server/paint-assets.ts';

// Both documents and their lazy chunks ship in the APK. The running desktop build is separate.
const target = resolve(process.argv[2]);
const outDir = join(target, 'mobile-ui');
// WorkspaceActivity uses this capability to route Back, expose backup links and
// resume a registered phone. Keep it on the packaged workspace entry only.
const navigation = 'cloustra-android-navigation';
await build({
  plugins: [{
    name: 'android-workspace-navigation',
    transformIndexHtml(html, {filename}) {
      if (filename !== resolve('index.html') || html.includes('name="' + navigation + '"')) return;
      return [{tag: 'meta', attrs: {name: navigation, content: '1'}}];
    },
  }],
  build: {
    outDir,
    emptyOutDir: true,
    copyPublicDir: false,
    rollupOptions: {input: {main: resolve('index.html'), office: resolve('office.html')}},
  },
});
const publicDir = resolve('public');
// The paint plugin is already emitted as its verified installable archive.
await cp(publicDir, outDir, {recursive:true, filter:path => path !== join(publicDir, 'tools/photocraft')});
const entry = await readFile(join(outDir, 'index.html'), 'utf8');
assert.ok(entry.includes('<meta name="cloustra-android-navigation" content="1"'), 'Android navigation marker missing');
const headers = {};
for (const file of await readdir(outDir, {recursive:true})) {
  const name = file.replaceAll('\\', '/');
  const policy = officeAssetHeaders('/' + name) ?? paintAssetHeaders('/' + name);
  if (policy) headers[name] = policy;
}
await writeFile(join(target, 'mobile-ui-headers.json'), JSON.stringify(headers));

// Build native Android resources from the same six palettes as the bundled UI.
if (process.argv[3]) {
  const css = await readFile('native/desktop/appearance.css', 'utf8');
  for (const night of [false, true]) {
    const dir = join(resolve(process.argv[3]), night ? 'values-night' : 'values');
    const styles = ['River', 'Forest', 'Square'].map(name => {
      const selector = ':root' + (night ? '[data-theme=dark]' : '') +
        '[data-interface-theme=classic][data-town-scenery=' + name.toLowerCase() + ']';
      const start = css.indexOf(selector);
      assert.ok(start >= 0, 'Missing palette ' + selector);
      const rule = css.slice(start, css.indexOf('}', start));
      const color = token => {
        const value = rule.match(new RegExp('--' + token + ':\\s*(#[a-f0-9]{6})\\s*;', 'i'))?.[1];
        assert.ok(value, 'Missing ' + token + ' in ' + selector);
        return value;
      };
      return [
        '  <style name="Workspace' + name + '" parent="WorkspacePhone">',
        '    <item name="android:colorAccent">' + color('accent') + '</item>',
        '    <item name="workspaceSolid">' + color('accent-solid') + '</item>',
        '    <item name="workspaceSelection">' + color('accent-soft') + '</item>',
        '  </style>',
      ].join('\n');
    });
    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, 'workspace_palette.xml'), ['<resources>', ...styles, '</resources>', ''].join('\n'));
  }
}
