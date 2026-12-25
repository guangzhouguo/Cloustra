import os from 'node:os';
import type { SystemSnapshot } from '../shared/types.js';
export async function getSystemSnapshot(appRoot = process.cwd()): Promise<SystemSnapshot> {
  return { hostname: os.hostname(), platform: `${os.platform()} ${os.release()}`, architecture: os.arch(), uptimeSeconds: os.uptime(),
    cpuCount: os.cpus().length, loadAverage: os.loadavg(), totalMemory: os.totalmem(), freeMemory: os.freemem(), appRoot, observedAt: new Date().toISOString() };
}
