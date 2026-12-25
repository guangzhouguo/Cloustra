import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, it, expect } from "vitest";
import { createApp } from "../src/server/app";
import { Store } from "../src/server/store";
import { CodexAdapter } from "../src/server/adapters/codex";
import { isAllowedPublicRequest } from "../src/server/public-policy";
import type { BrowserHttpPort } from "../src/server/browser/routes";
const clean: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of clean.splice(0)) await c();
});
it("keeps web tasks behind the existing CSRF boundary and exposes only scoped public routes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "butler-browser-http-")),
    store = new Store(join(dir, "state.sqlite"));
  const effects: unknown[] = [];
  const browser = {
    list: () => ({ jobs: [], configured: true }),
    history:()=>({jobs:[],configured:true,total:0}),
    message:(id:string,body:unknown)=>{effects.push({id,body});return {id};},
    get: (id: string) => ({ id }),
    start: (body: unknown) => {
      effects.push(body);
      return body;
    },
    respond: (id: string, body: unknown) => {
      effects.push({ id, body });
      return { id };
    },
    verificationFrame: async (id: string, verificationId: string) => ({
      id: '11111111-1111-4111-8111-111111111111',
      verificationId,
      width: 480,
      height: 800,
      image: "data:image/jpeg;base64,/9j/fixture",
    }),
    verificationInput: async (id: string, body: unknown) => {
      effects.push({ id, body });
      return { id: randomUUID() };
    },
    restartVerification: async (id:string,body:unknown)=>{effects.push({id,body});return {id:randomUUID()};},
    continueVerification: (id: string, body: unknown) => {
      effects.push({ id, body });
      return { id };
    },
    refresh: (id: string) => ({ id }),
    stop: async (id: string) => ({ id }),
    file: () => {
      throw Object.assign(Error("missing"), { status: 404 });
    },
  } as unknown as BrowserHttpPort;
  const app = createApp({
    store,
    adapter: new CodexAdapter({ codexHome: join(dir, "empty") }),
    projectRoot: dir,
    dataDir: dir,
    credentialConfigured: false,
    token: "fixture-token",
    browser,
    runtime: {
      send: async () => {
        throw Error("unused");
      },
      stop: async () => {},
      close: async () => {},
    },
  });
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  clean.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    app.locals.closeUploadTransfers();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const id = randomUUID();
  const body = {
    requestId: randomUUID(),
    text: "查看官网",
    model: "deepseek-v4-flash",
  };
  const post = (path: string, value: unknown, auth = true) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { "X-Butler-Token": "fixture-token" } : {}),
      },
      body: JSON.stringify(value),
    });
  expect((await post("/api/browser/jobs", body, false)).status).toBe(403);
  expect(effects).toEqual([]);
  expect(
    (await post("/api/browser/jobs", { ...body, script: "evil" })).status,
  ).toBe(400);
  expect((await post("/api/browser/jobs", body)).status).toBe(202);
  expect(effects).toHaveLength(1);
  expect((await fetch(base + "/api/browser/jobs/wrong")).status).toBe(400);
  expect(
    (
      await post(`/api/browser/jobs/${id}/respond`, {
        requestId: randomUUID(),
        cardId: "one",
        url: "https://evil.test",
      })
    ).status,
  ).toBe(400);
  expect(isAllowedPublicRequest("GET", "/api/browser/jobs")).toBe(true);
  expect(
    isAllowedPublicRequest("POST", `/api/browser/jobs/${id}/respond`),
  ).toBe(true);
  expect(
    isAllowedPublicRequest(
      "GET",
      `/api/browser/jobs/${id}/downloads/${randomUUID()}`,
    ),
  ).toBe(true);
  const verificationId = randomUUID(),
    frameId = randomUUID();
  const verifyPath = `/api/browser/jobs/${id}/verification`;
  expect(isAllowedPublicRequest("GET", verifyPath)).toBe(true);
  expect(isAllowedPublicRequest("POST", verifyPath + "/input")).toBe(true);
  expect(isAllowedPublicRequest("POST", verifyPath + "/continue")).toBe(true);
  expect(isAllowedPublicRequest("POST", verifyPath + "/restart")).toBe(true);
  expect(isAllowedPublicRequest("POST", verifyPath + "/evaluate")).toBe(false);
  const frameResponse = await fetch(
    base + verifyPath + "?verificationId=" + verificationId,
  );
  expect(frameResponse.status).toBe(200);
  expect(frameResponse.headers.get("cache-control")).toContain("no-store");
  expect((await frameResponse.json()).verificationId).toBe(verificationId);
  const unchanged=await fetch(base+verifyPath+'?verificationId='+verificationId+'&frameId=11111111-1111-4111-8111-111111111111');
  expect(unchanged.status).toBe(204);expect(await unchanged.text()).toBe('');
  expect(unchanged.headers.get('cache-control')).toContain('no-store');
  const changed=await fetch(base+verifyPath+'?verificationId='+verificationId+'&frameId='+randomUUID());
  expect(changed.status).toBe(200);expect((await changed.json()).image).toBeTruthy();
  expect((await fetch(base + verifyPath)).status).toBe(400);
  const verifyInput = {
    requestId: randomUUID(),
    verificationId,
    frameId,
    action: { kind: "click", x: 25, y: 60 },
  };
  const before = effects.length;
  expect((await post(verifyPath + "/input", verifyInput, false)).status).toBe(
    403,
  );
  expect(
    (
      await post(verifyPath + "/input", {
        ...verifyInput,
        action: { kind: "key", key: "Meta+L" },
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await post(verifyPath + "/input", {
        ...verifyInput,
        action: { kind: "click", x: -1, y: 0 },
      })
    ).status,
  ).toBe(400);
  expect(
    (await post(verifyPath + "/input", { ...verifyInput, script: "bad" }))
      .status,
  ).toBe(400);
  expect(effects).toHaveLength(before);
  expect((await post(verifyPath + "/input", verifyInput)).status).toBe(200);
  expect(effects).toHaveLength(before + 1);
  const restart={requestId:randomUUID(),verificationId};
  expect((await post(verifyPath+'/restart',restart,false)).status).toBe(403);
  expect((await post(verifyPath+'/restart',{...restart,url:'https://example.com'})).status).toBe(400);
  expect((await post(verifyPath+'/restart',restart)).status).toBe(200);
  expect(
    (
      await post(verifyPath + "/continue", {
        requestId: randomUUID(),
        verificationId,
        action: "skip",
      })
    ).status,
  ).toBe(202);
  for (const route of [
    "/api/browser/profile",
    "/api/browser/evaluate",
    `/api/browser/jobs/${id}/navigate`,
    `/api/browser/jobs/${id}/cookies`,
  ])
    expect(isAllowedPublicRequest("POST", route)).toBe(false);
  const messagePath=`/api/browser/jobs/${id}/messages`;
  const followup={...body,expectedTurnId:body.requestId};
  expect(isAllowedPublicRequest('POST',messagePath)).toBe(true);
  expect(isAllowedPublicRequest('GET','/api/browser/history')).toBe(true);
  expect((await post(messagePath,followup,false)).status).toBe(403);
  expect((await post(messagePath,{...followup,script:'forbidden'})).status).toBe(400);
  expect((await post(messagePath,followup)).status).toBe(202);
  expect((await post(`/api/browser/jobs/${id}/stop`,{})).status).toBe(400);
  expect((await post(`/api/browser/jobs/${id}/refresh`,{requestId:randomUUID()})).status).toBe(400);
  expect((await post(`/api/browser/jobs/${id}/stop`,{expectedTurnId:body.requestId})).status).toBe(200);
  expect((await post(`/api/browser/jobs/${id}/refresh`,{requestId:randomUUID(),expectedTurnId:body.requestId})).status).toBe(202);
  expect((await fetch(base+'/api/browser/history?offset=0')).status).toBe(200);
  expect((await fetch(base+'/api/browser/history?offset=-1')).status).toBe(400);
});
