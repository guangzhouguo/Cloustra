import assert from 'node:assert/strict';
import test from 'node:test';
import {screenshotDisplayOptions} from './screenshot-test-display.mjs';

test('routine runs skip visible screenshot tests even when a desktop is available', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    assert.match(screenshotDisplayOptions({DISPLAY: ':0'}, platform).skip, /test:screenshots/);
  }
});

test('an explicit acceptance run requires its own Linux X display', () => {
  const isolated = {CLOUSTRA_SCREENSHOT_XVFB: ':99', DISPLAY: ':99'};
  assert.deepEqual(screenshotDisplayOptions(isolated, 'linux'), {});
  for (const [env, platform] of [
    [isolated, 'darwin'],
    [{...isolated, DISPLAY: ':0'}, 'linux'],
    [{CLOUSTRA_SCREENSHOT_XVFB: ''}, 'linux'],
  ]) {
    assert.throws(() => screenshotDisplayOptions(env, platform), /Xvfb/);
  }
});
