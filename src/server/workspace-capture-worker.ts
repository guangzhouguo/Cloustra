import { parentPort, workerData } from 'node:worker_threads';
import { deserialize } from 'node:v8';
import { WorkspaceStore } from './agent-workspace.js';
import type { WorkspaceCaptureCommand } from './workspace-capture-port.js';

const store = new WorkspaceStore(workerData.filename);
const port = parentPort!;
port.on('message', (message: { close: true } | { id: number; packet: Uint8Array }) => {
  if ('close' in message) {
    store.close();
    port.close();
    return;
  }
  try {
    const command = deserialize(message.packet) as WorkspaceCaptureCommand;
    switch (command.method) {
      case 'capture': store.capture(...command.args); break;
      case 'captureKnown': store.captureKnown(...command.args); break;
      case 'capturePage': store.capturePage(...command.args); break;
    }
    port.postMessage({ id: message.id });
  } catch {
    port.postMessage({ id: message.id, error: true });
  }
});
