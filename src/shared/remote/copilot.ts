import { z } from 'zod';
import { contract, uuidParams } from './contracts.js';

export const copilotTurnSchema = z
  .object({
    requestId: z.string().uuid(),
    text: z.string().trim().min(1).max(8000),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(4000) }).strict())
      .max(16),
    sessionId: z.string().uuid().optional(),
  })
  .strict();
export type CopilotTurnInput = z.infer<typeof copilotTurnSchema>;
export const copilotReplySchema = z
  .object({
    text: z.string().min(1).max(16000),
    links: z
      .array(z.object({ label: z.string().min(1).max(200), sessionId: z.string().uuid() }).strict())
      .max(8)
      .optional(),
    openSessionId: z.string().uuid().optional(),
  })
  .strict();
export type CopilotReply = z.infer<typeof copilotReplySchema>;
export const COPILOT_CONTRACTS = [
  contract('copilot.firstSentence', 'GET', '/api/copilot/turns/:id/first-sentence', { params: uuidParams, timeoutMs: 15000 }),
  contract('copilot.turn', 'POST', '/api/copilot/turn', {
    body: copilotTurnSchema,
    bodyLimit: 96 * 1024,
    mutation: 'receipt',
    receiptOwner: 'domain',
    timeoutMs: 120000,
  }),
];
