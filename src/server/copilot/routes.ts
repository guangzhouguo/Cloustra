import { sessionOperationError } from '../session-operations.js';
import type { CopilotService } from './service.js';
import { copilotTurnSchema } from '../../shared/remote/copilot.js';
import { json, type RemoteHandlers } from '../remote/types.js';
export function createCopilotHandlers(service: CopilotService): RemoteHandlers {
  return {
    'copilot.firstSentence': async ({ params }, context) => ({
      kind: 'json',
      status: 200,
      body: { text: await service.firstSentence(params.id, context) },
      httpHeaders: { 'Cache-Control': 'no-store' },
    }),
    'copilot.turn': async ({ body }, context) => {
      context.assertAuthorized();
      context.signal.throwIfAborted();
      let value;
      try {
        value = await service.turn(copilotTurnSchema.parse(body), context);
      } catch (error) {
        if ((error as { code?: string } | null)?.code !== 'COPILOT_NOT_DISPATCHED') throw error;
        const result = sessionOperationError(error);
        return json(
          { error: (result.body as { error: string }).error, code: 'COPILOT_NOT_DISPATCHED' },
          result.status,
        );
      }
      context.assertAuthorized();
      context.signal.throwIfAborted();
      return json(value);
    },
  };
}
