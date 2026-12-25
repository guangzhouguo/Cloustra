// Only the screenshot runner sets this marker, inside its fresh xvfb-run display.
export function screenshotDisplayOptions(env = process.env, platform = process.platform) {
  const display = env.CLOUSTRA_SCREENSHOT_XVFB;
  if (display === undefined) return {skip: 'Run npm run test:screenshots on an isolated Linux display'};
  if (platform !== 'linux' || !display || env.DISPLAY !== display) {
    throw new Error('Screenshot acceptance requires the Xvfb display created by npm run test:screenshots');
  }
  return {};
}

// Runs in the overlay. The initial full-screen selection also enables Copy.
export function readCompletedCrop() {
  const selection = document.getElementById('selection');
  if (selection.hidden || selection.dataset.full !== 'false' || document.getElementById('copy').disabled) return null;
  return Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Number(selection.dataset[key])]));
}
