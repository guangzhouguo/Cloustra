import {pagesQuery} from './collection.js';
import {z} from 'zod';
import {contract} from './contracts.js';
import {modelIdSchema} from '../model-service.js';
export const browserDisplayQuery=pagesQuery.extend({before:z.string().min(1).max(200).optional(),requestId:z.string().uuid().optional()}).strict();
export const browserStartSchema = z
  .object({
    requestId: z.string().uuid(),
    text: z.string().trim().min(1).max(12000),
    model: modelIdSchema,
  })
  .strict();
export const browserMessageSchema = browserStartSchema.extend({expectedTurnId:z.string().min(1).max(200)}).strict();
export const browserRespondSchema = z
  .object({
    requestId: z.string().uuid(),
    cardId: z.string().min(1).max(200),
    optionId: z.string().max(200).optional(),
    values: z
      .record(z.string().max(200), z.string().max(8000))
      .refine((v) => Object.keys(v).length <= 30)
      .optional(),
    action: z.literal("download").optional(),
  })
  .strict();
export const browserVerificationInputSchema = z
  .object({
    requestId: z.string().uuid(),
    verificationId: z.string().uuid(),
    frameId: z.string().uuid(),
    action: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("click"),
          x: z.number().finite().min(0).max(4096),
          y: z.number().finite().min(0).max(4096),
        })
        .strict(),
      z
        .object({
          kind: z.literal("scroll"),
          deltaY: z.number().finite().min(-2000).max(2000),
        })
        .strict(),
      z
        .object({
          kind: z.literal("key"),
          key: z.enum([
            "Tab",
            "Shift+Tab",
            "Enter",
            "Space",
            "Backspace",
            "ArrowUp",
            "ArrowDown",
            "ArrowLeft",
            "ArrowRight",
            "Escape",
          ]),
        })
        .strict(),
      z
        .object({ kind: z.literal("text"), text: z.string().min(1).max(2000).refine(value => {
          try { encodeURIComponent(value); return true; } catch { return false; }
        }) })
        .strict(),
    ]),
  })
  .strict();
export const browserVerificationContinueSchema = z
  .object({
    requestId: z.string().uuid(),
    verificationId: z.string().uuid(),
    action: z.enum(["continue", "skip"]),
  })
  .strict();
export const browserVerificationRestartSchema=z.object({requestId:z.string().uuid(),verificationId:z.string().uuid()}).strict();
/** Public domain destinations; business validators remain shared with HTTP handlers. */
export const BROWSER_CONTRACTS=[
 contract('browser.getBrowserHistory','GET','/api/browser/history',{params:z.object({}).strict(),query:pagesQuery.extend({offset:z.coerce.number().int().min(0).max(100000).default(0)}).strict(),bodyLimit:524288}),
 contract('browser.postBrowserJobsByIdMessages','POST','/api/browser/jobs/:id/messages',{params:z.object({id:z.string().uuid()}).strict(),query:z.record(z.string(),z.string()),body:browserMessageSchema,bodyLimit:524288,mutation:'receipt',receiptOwner:'domain'}),
 contract('browser.getBrowserJobs','GET','/api/browser/jobs',{params:z.object({}).strict(),query:z.record(z.string(),z.string()),bodyLimit:524288}),
 contract('browser.postBrowserJobs','POST','/api/browser/jobs',{params:z.object({}).strict(),query:z.record(z.string(),z.string()),body:browserStartSchema,bodyLimit:524288,mutation:'receipt',receiptOwner:'domain'}),
 contract('browser.record','GET','/api/browser/jobs/:id/record',{params:z.object({id:z.string().uuid()}).strict(),query:z.object({}).strict(),bodyLimit:524288,responseKind:'file'}),
 contract('browser.getBrowserJobsById','GET','/api/browser/jobs/:id',{params:z.object({id:z.string().uuid()}).strict(),query:browserDisplayQuery,bodyLimit:524288}),
 contract('browser.getBrowserJobsByIdVerification','GET','/api/browser/jobs/:id/verification',{params:z.object({id:z.string().uuid()}).strict(),query:z.object({verificationId:z.string().uuid(),frameId:z.string().uuid().optional()}).strict(),bodyLimit:524288}),
 contract('browser.postBrowserJobsByIdVerificationInput','POST','/api/browser/jobs/:id/verification/input',{params:z.object({id:z.string().uuid()}).strict(),query:z.record(z.string(),z.string()),body:browserVerificationInputSchema,bodyLimit:524288,mutation:'receipt',receiptOwner:'domain'}),
 contract('browser.postBrowserJobsByIdVerificationRestart','POST','/api/browser/jobs/:id/verification/restart',{params:z.object({id:z.string().uuid()}).strict(),query:z.record(z.string(),z.string()),body:browserVerificationRestartSchema,bodyLimit:524288,mutation:'receipt',receiptOwner:'domain'}),
 contract('browser.postBrowserJobsByIdVerificationContinue','POST','/api/browser/jobs/:id/verification/continue',{params:z.object({id:z.string().uuid()}).strict(),query:z.record(z.string(),z.string()),body:browserVerificationContinueSchema,bodyLimit:524288,mutation:'receipt',receiptOwner:'domain'}),
 contract('browser.postBrowserJobsByIdRespond','POST','/api/browser/jobs/:id/respond',{params:z.object({id:z.string().uuid()}).strict(),query:z.record(z.string(),z.string()),body:browserRespondSchema,bodyLimit:524288,mutation:'receipt',receiptOwner:'domain'}),
 contract('browser.postBrowserJobsByIdRefresh','POST','/api/browser/jobs/:id/refresh',{params:z.object({id:z.string().uuid()}).strict(),query:z.record(z.string(),z.string()),body:z.object({requestId:z.string().uuid(),expectedTurnId:z.string().min(1).max(200)}).strict(),bodyLimit:524288,mutation:'receipt',receiptOwner:'domain'}),
 contract('browser.postBrowserJobsByIdStop','POST','/api/browser/jobs/:id/stop',{params:z.object({id:z.string().uuid()}).strict(),query:z.record(z.string(),z.string()),body:z.object({expectedTurnId:z.string().min(1).max(200)}).strict(),bodyLimit:524288}),
 contract('browser.getBrowserJobsByIdDownloadsByFileId','GET','/api/browser/jobs/:id/downloads/:fileId',{params:z.object({id:z.string().uuid(),fileId:z.string().uuid()}).strict(),query:z.record(z.string(),z.string()),bodyLimit:524288,responseKind:'file'}),
];
