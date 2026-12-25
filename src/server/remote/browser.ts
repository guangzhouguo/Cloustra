import {pagesQuery} from '../../shared/remote/collection.js';
import {boundedLegacy} from './collection.js';
import {browserDisplay,browserPublicRecord} from '../browser/display.js';
import {browserDisplayQuery} from '../../shared/remote/browser.js';
import {domainBuilder,remotePath,remoteBytes,json} from './domain.js';
import {BROWSER_CONTRACTS} from '../../shared/remote/browser.js';
import { z } from "zod";
import { resolve } from "node:path";
import {
  browserRespondSchema,
  browserMessageSchema,
  browserStartSchema,
  browserVerificationInputSchema,
  browserVerificationContinueSchema,
  browserVerificationRestartSchema,
  type BrowserService,
} from "../browser/service.js";
export type BrowserHttpPort = Pick<
  BrowserService,
  | "list"
  | "get"
  | "start"
  | "respond"
  | "message"
  | "history"
  | "refresh"
  | "stop"
  | "file"
  | "verificationFrame"
  | "verificationInput"
  | "restartVerification"
  | "continueVerification"
>;
export function createBrowserHandlers(browser?: BrowserHttpPort) {
  const {handlers,register}=domainBuilder(BROWSER_CONTRACTS);
  const port = () => {
    if (!browser)
      throw Object.assign(Error("网页助手尚未连接。"), { status: 503 });
    return browser;
  };
  const display=(job:Parameters<typeof browserDisplay>[0],query:Record<string,string>,requestId?:string)=>query.pages==='true'?browserDisplay(job,{...browserDisplayQuery.parse(query),...(requestId?{requestId}:{})}):boundedLegacy(browserPublicRecord(job));
  const id = (value: unknown) => z.string().uuid().parse(value);
  register('GET', '/api/browser/history', async (call) => {
    const wireQuery = call.query;
    const query = pagesQuery.extend({ offset: z.coerce.number().int().min(0).max(100000).default(0) }).strict().parse(wireQuery);
    const page=port().history(query.offset);return json(boundedLegacy({...page,jobs:page.jobs.map(job=>display(job,{...(call.query.pages?{pages:call.query.pages}:{})}))}),200);
});
  register('POST', '/api/browser/jobs/:id/messages', async (call) => {
    const body=browserMessageSchema.parse(call.body);return json(display(port().message(id(call.params.id),body),call.query,body.requestId),202);
});
  register('GET', '/api/browser/jobs', async (call) => {
    const page=port().list();return json(boundedLegacy({...page,jobs:page.jobs.map(job=>display(job,{...(call.query.pages?{pages:call.query.pages}:{})}))}),200);
});
  register('POST', '/api/browser/jobs', async (call) => {
    return json(display(port().start(browserStartSchema.parse(call.body)),call.query), 202);
});
  register('GET', '/api/browser/jobs/:id', async (call) => {
    return json(display(port().get(id(call.params.id)),call.query),200);
});
  register('GET','/api/browser/jobs/:id/record',async call=>remoteBytes(Buffer.from(JSON.stringify(browserPublicRecord(port().get(id(call.params.id))))),'application/json',{'Content-Disposition':'attachment; filename="Browser-conversation.json"'},'Browser-conversation.json'));
  register('GET', '/api/browser/jobs/:id/verification', async (call) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const query = z
        .object({ verificationId: z.string().uuid(), frameId: z.string().uuid().optional() })
        .strict()
        .parse(wireQuery);
    headers["Cache-Control"] = "private, no-store";
    const frame = await port().verificationFrame(id(call.params.id), query.verificationId);
    // Auth and current-task checks still run. No image transfer for unchanged pixels.
    if (query.frameId === frame.id) {
        return json(undefined, 204, headers);
    }
    return json(frame, 200, headers);
});
  register('POST', '/api/browser/jobs/:id/verification/input', async (call) => {
    const headers: Record<string, string> = {};
    headers["Cache-Control"] = "private, no-store";
    return json(await port().verificationInput(id(call.params.id), browserVerificationInputSchema.parse(call.body)), 200, headers);
});
  register('POST', '/api/browser/jobs/:id/verification/restart', async (call) => {
    const headers: Record<string, string> = {};
    headers["Cache-Control"] = "private, no-store";
    return json(await port().restartVerification(id(call.params.id), browserVerificationRestartSchema.parse(call.body)), 200, headers);
});
  register('POST', '/api/browser/jobs/:id/verification/continue', async (call) => {
    return json(display(port().continueVerification(id(call.params.id), browserVerificationContinueSchema.parse(call.body)),call.query), 202);
});
  register('POST', '/api/browser/jobs/:id/respond', async (call) => {
    return json(display(port().respond(id(call.params.id), browserRespondSchema.parse(call.body)),call.query), 202);
});
  register('POST', '/api/browser/jobs/:id/refresh', async (call) => {
    const body = z
        .object({ requestId: z.string().uuid(), expectedTurnId: z.string().min(1).max(200) })
        .strict()
        .parse(call.body);
    return json(display(port().refresh(id(call.params.id), body.requestId, body.expectedTurnId),call.query), 202);
});
  register('POST', '/api/browser/jobs/:id/stop', async (call) => {
    const body = z.object({ expectedTurnId: z.string().min(1).max(200) }).strict().parse(call.body);
    return json(display(await port().stop(id(call.params.id), body.expectedTurnId),call.query), 200);
});
  register('GET', '/api/browser/jobs/:id/downloads/:fileId', async (call) => {
    const headers: Record<string, string> = {};
    const file = port().file(id(call.params.id), id(call.params.fileId));
    headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`;
    return await remotePath(resolve(file.path), "application/octet-stream", headers);
});
  return handlers;
}
