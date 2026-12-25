import {app} from 'electron';
import {captureStartupEvents} from './updates/startup-events.mjs';

// Windows replaces the complete application instead of using macOS runtime slots.
const release=captureStartupEvents(app);
await import('./main.mjs');
release();
