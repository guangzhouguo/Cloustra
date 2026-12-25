import {z} from 'zod';
import {contract} from './contracts.js';
import {
  claimChange,
  ledgerChange,
  reminderChange,
  yearChange,
  hashId,
  uuid,
  querySchema,
  requestMeta,
  personalNames,
  type PersonalArea,
} from '../personal/domain.js';
const mutations = {ledger: ledgerChange, reminders: reminderChange, claims: claimChange, yearbook: yearChange};
export const personalPart = z
  .object({
    ...requestMeta,
    hash: hashId,
    size: z
      .number()
      .int()
      .min(1)
      .max(12 * 1024 * 1024),
    index: z.number().int().min(0).max(255),
    data: z.string().min(4).max(65536),
  })
  .strict();
export const reminderCheck = z.object({...requestMeta, id: uuid}).strict();
export const reminderDevice = z.object({...requestMeta, deviceId: uuid, enabled: z.boolean()}).strict();
export const assistInput = z
  .object({
    ...requestMeta,
    area: z.enum(['ledger', 'yearbook']),
    year: z.string().regex(/^\d{4}$/),
    ids: z.array(z.string().min(1).max(100)).min(1).max(16),
  })
  .strict();
export const PERSONAL_CONTRACTS = [
  ...(Object.keys(personalNames) as PersonalArea[]).flatMap((area) => [
    contract('personal.' + area + '.list', 'GET', '/api/personal/' + area, {query: querySchema}),
    contract('personal.' + area + '.change', 'POST', '/api/personal/' + area, {
      body: z.object({...requestMeta, change: mutations[area]}).strict(),
      bodyLimit: 400000,
      mutation: 'idempotent',
      receiptOwner: 'domain',
    }),
  ]),
  contract('personal.file.put', 'POST', '/api/personal/claims/file', {
    body: personalPart,
    bodyLimit: 70000,
    mutation: 'idempotent',
    receiptOwner: 'domain',
  }),
  contract('personal.file.read', 'GET', '/api/personal/claims/file/:hash', {
    params: z.object({hash: hashId}).strict(),
    query: z.object({archive: hashId, index: z.string().regex(/^\d{1,3}$/)}).strict(),
  }),
  contract('personal.reminders.check', 'POST', '/api/personal/reminders/check', {
    body: reminderCheck,
    mutation: 'receipt',
    receiptOwner: 'domain',
    timeoutMs: 60000,
  }),
  contract('personal.reminders.deviceStatus', 'GET', '/api/personal/reminders/device', {
    query: z.object({archive: hashId, deviceId: uuid}).strict(),
  }),
  contract('personal.reminders.device', 'POST', '/api/personal/reminders/device', {
    body: reminderDevice,
    mutation: 'idempotent',
    receiptOwner: 'domain',
  }),
  contract('personal.assist', 'POST', '/api/personal/assist', {
    body: assistInput,
    mutation: 'receipt',
    receiptOwner: 'domain',
    timeoutMs: 105000,
  }),
];
