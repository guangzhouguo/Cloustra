// The Android workspace uses the system WebView. Android 9 devices can still
// ship Chromium 78. Keep the other engines supported by the Vite 8 build.
export const workspaceBrowserTargets = ['chrome78', 'edge111', 'firefox114', 'safari16.4', 'ios16.4'];
