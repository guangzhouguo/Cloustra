import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { BrowserStore } from "../src/server/browser/store";
import { BrowserService } from "../src/server/browser/service";
import type { BrowserDecision, BrowserSnapshot } from "../src/shared/browser";
const clean: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of clean.splice(0)) await c();
});
const snapshot: BrowserSnapshot = {
  id: "page-v1",
  url: "https://example.com/form",
  title: "真实网页",
  text: "请选择并提交",
  observedAt: "2026-10-14",
  truncated: false,
  elements: [
    { id: "field", kind: "input", label: "登录密码", inputType: "password" },
    { id: "submit", kind: "button", label: "登录" },
    {
      id: "link",
      kind: "link",
      label: "资料",
      href: "https://example.com/result.pdf",
    },
  ],
};
async function setup(decisions: BrowserDecision[]) {
  const dir = mkdtempSync(join(tmpdir(), "butler-browser-service-"));
  const store = new BrowserStore(join(dir, "browser.sqlite"));
  const engine = {
    navigate: vi.fn(async (_id: string, _url: string) => snapshot),
    read: vi.fn(async () => snapshot),
    act: vi.fn(async () => ({ ...snapshot, id: "page-v2", text: "成功" })),
    download: vi.fn(async () => ({
      id: randomUUID(),
      name: "paper.pdf",
      size: 4,
      path: join(dir, "file"),
      mimeType: "application/pdf",
    })),
    verificationStream: vi.fn(async (_id:string,_frame:(value:any)=>void,_error:(error:Error)=>void)=>({input:vi.fn(async(_input:unknown)=>{}),refresh:vi.fn(async()=>{}),close:vi.fn(async()=>{})})),
    verificationFrame: vi.fn(async () => ({
      id: randomUUID(),
      width: 480,
      height: 800,
      image: "data:image/jpeg;base64,/9j/fixture",
    })),
    verificationInput: vi.fn(async (_id: string, _input: unknown) => ({
      id: randomUUID(),
      width: 480,
      height: 800,
      image: "data:image/jpeg;base64,/9j/fixture",
    })),
    verificationRestart: vi.fn(async (_id:string,_url:string)=>({id:randomUUID(),width:480,height:800,image:'data:image/jpeg;base64,/9j/fixture'})),
    closePage: vi.fn(async (_id: string) => {}),
    close: vi.fn(async () => {}),
  };
  const inputs: unknown[] = [];
  const driverFactory = async () => ({
    decide: async (input: unknown) => {
      inputs.push(input);
      const next = decisions.shift();
      if (!next) throw Error("No decision");
      return next;
    },
    close: async () => {},
  });
  const service = new BrowserService({
    store,
    engine,
    driverFactory,
    projectRoot: dir,
    dataDir: dir,
    isConfigured: () => true,
  });
  clean.push(async () => {
    await service.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { service, store, engine, inputs, dir };
}
const request = () => ({
  requestId: randomUUID(),
  text: "请打开 https://example.com/form 帮我处理表单",
  model: "deepseek-v4-flash" as const,
});
const present: BrowserDecision = {
  kind: "present",
  title: "登录",
  summary: "请填写登录信息",
  cards: [
    {
      kind: "form",
      title: "登录",
      description: "网站登录",
      fieldIds: ["field"],
      submitId: "submit",
    },
  ],
};
it("fetches before grounding generated form cards, then acts only on explicit response without persisting secrets", async () => {
  const { service, store, engine, inputs, dir } = await setup([
    { kind: "navigate", url: snapshot.url },
    present,
    { kind: "present", title: "完成", summary: "网站返回成功", cards: [] },
  ]);
  const job = service.start(request());
  await service.idle();
  const ready = service.get(job.id);
  expect(ready.status).toBe("waiting");
  expect(ready.sources[0].url).toBe(snapshot.url);
  expect(engine.act).not.toHaveBeenCalled();
  const card = ready.view!.cards[0];
  const body = {
    requestId: randomUUID(),
    cardId: card.id,
    values: { field: "secret-password-123" },
  };
  service.respond(job.id, body);
  service.respond(job.id, body);
  await service.idle();
  expect(engine.act).toHaveBeenCalledTimes(1);
  expect(engine.act.mock.calls[0]).toEqual([
    job.id,
    {
      snapshotId: "page-v1",
      fields: { field: "secret-password-123" },
      clickId: "submit",
    },
  ]);
  expect(service.get(job.id).status).toBe("completed");
  expect(JSON.stringify(inputs)).not.toContain("secret-password-123");
  expect(JSON.stringify(store.record(job.id))).not.toContain(
    "secret-password-123",
  );
  for (const suffix of ["", "-wal"])
    try {
      expect(
        readFileSync(join(dir, "browser.sqlite" + suffix)).includes(
          Buffer.from("secret-password-123"),
        ),
      ).toBe(false);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
});
it("rejects invented elements and never executes model-proposed forms automatically", async () => {
  const { service, engine } = await setup([
    { kind: "navigate", url: snapshot.url },
    {
      ...present,
      cards: [
        {
          kind: "form",
          title: "假字段",
          description: "",
          fieldIds: ["invented"],
          submitId: "submit",
        },
      ],
    },
  ]);
  const job = service.start(request());
  await service.idle();
  expect(service.get(job.id).status).toBe("failed");
  expect(engine.act).not.toHaveBeenCalled();
});
it("rejects wrong card IDs, extra fields, and changed request IDs without calling the browser", async () => {
  const { service, engine } = await setup([
    { kind: "navigate", url: snapshot.url },
    present,
  ]);
  let job = service.start(request());
  await service.idle();
  job = service.get(job.id);
  expect(() =>
    service.respond(job.id, {
      requestId: randomUUID(),
      cardId: "wrong",
      values: { field: "secret" },
    }),
  ).toThrow();
  expect(() =>
    service.respond(job.id, {
      requestId: randomUUID(),
      cardId: job.view!.cards[0].id,
      values: { other: "secret" },
    }),
  ).toThrow();
  expect(engine.act).not.toHaveBeenCalled();
});
it("deduplicates starts and marks interrupted jobs without replaying browser mutations", async () => {
  const { service, store } = await setup([]);
  const req = request();
  const a = service.start(req),
    b = service.start(req);
  expect(a.id).toBe(b.id);
  expect(() => service.start({ ...req, text: "different" })).toThrow();
  await service.idle();
  store.update(a.id, { status: "running" });
  store.recover();
  expect(store.get(a.id)?.status).toBe("failed");
});
it("follows only links in the latest page rather than arbitrary action element IDs", async () => {
  const { service, engine } = await setup([
    { kind: "navigate", url: snapshot.url },
    { kind: "follow", elementId: "submit" },
  ]);
  const job = service.start(request());
  await service.idle();
  expect(service.get(job.id).status).toBe("failed");
  expect(engine.navigate).toHaveBeenCalledTimes(1);
  expect(engine.act).not.toHaveBeenCalled();
});
it("does not replay a possibly submitted action after a transport failure", async () => {
  const { service, engine } = await setup([
    { kind: "navigate", url: snapshot.url },
    present,
  ]);
  const job = service.start(request());
  await service.idle();
  engine.act.mockRejectedValueOnce(Error("connection lost after submit"));
  const body = {
    requestId: randomUUID(),
    cardId: service.get(job.id).view!.cards[0].id,
    values: { field: "private" },
  };
  service.respond(job.id, body);
  await service.idle();
  service.respond(job.id, body);
  await service.idle();
  expect(engine.act).toHaveBeenCalledTimes(1);
  expect(service.get(job.id).status).toBe("failed");
});
it("masks short and URL-encoded form secrets before storing the next observation or calling the model", async () => {
  const { service, engine, inputs, store } = await setup([
    { kind: "navigate", url: snapshot.url },
    present,
    { kind: "present", title: "完成", summary: "已核对", cards: [] },
  ]);
  const job = service.start(request());
  await service.idle();
  engine.act.mockResolvedValueOnce({
    ...snapshot,
    id: "after",
    text: "value a&",
    url: "https://example.com/return?code=a%26",
  });
  service.respond(job.id, {
    requestId: randomUUID(),
    cardId: service.get(job.id).view!.cards[0].id,
    values: { field: "a&" },
  });
  await service.idle();
  expect(JSON.stringify(inputs)).not.toContain("a%26");
  expect(JSON.stringify(inputs)).not.toContain("value a&");
  expect(JSON.stringify(store.record(job.id))).not.toContain("a%26");
});
it("never presents unsupported factual results without first obtaining web evidence", async () => {
  const { service } = await setup([
    {
      kind: "present",
      title: "伪结果",
      summary: "未访问就声称已读取",
      cards: [],
    },
  ]);
  const job = service.start(request());
  await service.idle();
  expect(service.get(job.id).status).toBe("failed");
  expect(service.get(job.id).view).toBeNull();
});
it("releases older idle pages so the eleventh task can still read the web", async () => {
  const decisions: BrowserDecision[] = Array.from(
    { length: 11 },
    () =>
      [
        { kind: "navigate", url: snapshot.url },
        { kind: "present", title: "已读取", summary: "网页结果", cards: [] },
      ] as BrowserDecision[],
  ).flat();
  const { service, engine } = await setup(decisions);
  const open = new Set<string>();
  engine.navigate.mockImplementation(async (id: string) => {
    if (!open.has(id) && open.size >= 10) throw Error("page limit");
    open.add(id);
    return snapshot;
  });
  engine.closePage.mockImplementation(async (id: string) => {
    open.delete(id);
  });
  let first = "";
  for (let index = 0; index < 11; index++) {
    const job = service.start(request());
    if (!first) first = job.id;
    await service.idle();
    expect(service.get(job.id).status).toBe("completed");
  }
  expect(engine.closePage).toHaveBeenCalledWith(first);
  expect(open.size).toBeLessThanOrEqual(10);
});
it("renders observation citations as short source numbers without exposing internal identifiers", async () => {
  const { service } = await setup([
    { kind: "navigate", url: snapshot.url },
    {
      kind: "present",
      title: "结果",
      summary: "网页内容 [snapshot-1]",
      cards: [{ kind: "facts", title: "要点", items: ["这是事实 [page-v1]"] }],
    },
  ]);
  const job = service.start(request());
  await service.idle();
  expect(service.get(job.id).view?.summary).toBe("网页内容 [1]");
  expect(service.get(job.id).view?.cards[0]).toMatchObject({
    items: ["这是事实 [1]"],
  });
});

const googleSearch: BrowserSnapshot = {
  ...snapshot,
  id: "google-page",
  url: "https://www.google.com/search?q=Python",
  title: "Python - Google 搜索",
  text: "Python 官方网站。",
  elements: [
    {
      id: "google-result",
      kind: "link",
      label: "Python 官方下载",
      href: "https://www.python.org/downloads/?utm_source=google#download",
    },
  ],
};
const bingSearch: BrowserSnapshot = {
  ...snapshot,
  id: "bing-page",
  url: "https://www.bing.com/search?q=Python&format=rss",
  title: "",
  text: "<rss><channel><item><title>Download Python</title><link>https://www.python.org/downloads/</link><description>Official downloads</description></item><item><title>Python docs</title><link>https://docs.python.org/3/</link></item></channel></rss>",
  elements: [],
};
const searchPresent: BrowserDecision = {
  kind: "present",
  title: "搜索结果",
  summary: "已找到官方入口",
  cards: [],
};
it("searches both providers, merges duplicate destinations and gives the model both sources as read-only leads", async () => {
  const { service, engine, inputs } = await setup([
    { kind: "search", query: "Python 官方下载" },
    searchPresent,
  ]);
  engine.navigate.mockImplementation(async (_id, url) =>
    url.includes("google.com") ? googleSearch : bingSearch,
  );
  const task = service.start(request());
  await service.idle();
  const job = service.get(task.id);
  expect(engine.navigate).toHaveBeenCalledTimes(2);
  expect(job.status).toBe("completed");
  expect(job.sources.map((s) => s.id)).toEqual(["google-page", "bing-page"]);
  expect((job as any).searches[0].results).toEqual([
    {
      title: "Python 官方下载",
      url: "https://www.python.org/downloads/",
      providers: ["google", "bing"],
    },
    {
      title: "Python docs",
      url: "https://docs.python.org/3/",
      providers: ["bing"],
    },
  ]);
  expect(
    (inputs[1] as any).searches[0].attempts.map((a: any) => a.status),
  ).toEqual(["read", "read"]);
  expect(
    (inputs[1] as any).observations.every((s: any) => s.elements.length === 0),
  ).toBe(true);
});
it("retains Bing results and explicitly records Google unavailability without invented evidence", async () => {
  const { service, engine } = await setup([
    { kind: "search", query: "Python" },
    searchPresent,
  ]);
  engine.navigate.mockImplementation(async (_id, url) => {
    if (url.includes("google.com")) throw Error("network unavailable");
    return bingSearch;
  });
  const task = service.start(request());
  await service.idle();
  const job = service.get(task.id);
  expect(job.status).toBe("completed");
  expect(job.sources.map((s) => s.id)).toEqual(["bing-page"]);
  expect((job as any).searches[0].attempts).toMatchObject([
    { provider: "google", status: "unavailable" },
    { provider: "bing", status: "read" },
  ]);
});
it("does not report empty search pages as successful web research", async () => {
  const { service, engine, inputs } = await setup([
    { kind: "search", query: "Python" },
    searchPresent,
  ]);
  engine.navigate.mockImplementation(async (_id, url) =>
    url.includes("google.com")
      ? { ...googleSearch, elements: [], text: "no results" }
      : { ...bingSearch, text: "没有搜索结果" },
  );
  const task = service.start(request());
  await service.idle();
  const job = service.get(task.id);
  expect(job.status).toBe("failed");
  expect(job.sources).toEqual([]);
  expect(job.error).toContain("Google 和 Bing");
  // The agent receives failed search feedback before it is allowed to answer.
  expect(inputs).toHaveLength(2);
});
it("does not start the second provider or save late results after cancellation", async () => {
  const { service, engine } = await setup([
    { kind: "search", query: "Python" },
    searchPresent,
  ]);
  let release!: (s: BrowserSnapshot) => void;
  engine.navigate.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const task = service.start(request());
  await vi.waitFor(() => expect(engine.navigate).toHaveBeenCalledTimes(1));
  await service.stop(task.id);
  release(googleSearch);
  await service.idle();
  expect(engine.navigate).toHaveBeenCalledTimes(1);
  expect(service.get(task.id).status).toBe("cancelled");
  expect(service.get(task.id).sources).toEqual([]);
});

const challenge = {
  ...googleSearch,
  url: "https://www.google.com/sorry/index?continue=private-challenge",
  text: "unusual traffic",
  elements: [],
};
async function verificationSetup() {
  const state = await setup([
    { kind: "search", query: "Python" },
    searchPresent,
  ]);
  state.engine.navigate.mockImplementation(async (_id, url) =>
    url.includes("google.com") ? challenge : bingSearch,
  );
  const task = state.service.start(request());
  await state.service.idle();
  return { ...state, id: task.id };
}
it('reopens only the original search on explicit recovery, without a model call or input replay',async()=>{
  const {service,id,engine,inputs}=await verificationSetup();
  const verificationId=service.get(id).verification!.id;
  const body={requestId:randomUUID(),verificationId};
  const frame=await service.restartVerification(id,body);
  expect(frame.verificationId).toBe(verificationId);
  expect(engine.verificationRestart).toHaveBeenCalledExactlyOnceWith(id,'https://www.google.com/search?q=Python&hl=zh-CN');
  await service.restartVerification(id,body);
  expect(engine.verificationRestart).toHaveBeenCalledTimes(1);
  expect(engine.verificationInput).not.toHaveBeenCalled();expect(inputs).toHaveLength(1);
  expect(service.get(id).status).toBe('waiting');
  await expect(service.restartVerification(id,{...body,requestId:randomUUID(),verificationId:randomUUID()})).rejects.toThrow();
  await expect(service.restartVerification(id,{...body,url:'https://example.com'} as any)).rejects.toThrow();
});
it('does not reload an existing page just because its current redirect cannot be streamed',async()=>{
  const {service,id,engine}=await verificationSetup(),verificationId=service.get(id).verification!.id;
  engine.verificationStream.mockRejectedValueOnce(Object.assign(Error('transition unavailable'),{status:403}));
  await expect(service.openVerificationStream(id,verificationId,()=>{},()=>{})).rejects.toMatchObject({status:403});
  expect(engine.verificationRestart).not.toHaveBeenCalled();
  expect(service.get(id).status).toBe('waiting');
  engine.read.mockResolvedValue({...googleSearch,url:'https://www.google.com.hk/search?q=Python'});
  const resumed=await service.verificationCompleted(id,verificationId);
  expect(resumed?.status).toBe('queued');
});
it('restores a missing live page once using only the saved search and never replays controls',async()=>{
  const {service,id,engine}=await verificationSetup();const verificationId=service.get(id).verification!.id;
  engine.verificationStream.mockRejectedValueOnce(Object.assign(Error('closed'),{status:410}));
  const frames:unknown[]=[];const live=await service.openVerificationStream(id,verificationId,frame=>frames.push(frame),()=>{});
  expect(engine.verificationRestart).toHaveBeenCalledExactlyOnceWith(id,'https://www.google.com/search?q=Python&hl=zh-CN');
  const port=await engine.verificationStream.mock.results.at(-1)!.value;
  const body={requestId:randomUUID(),verificationId,frameId:randomUUID(),action:{kind:'click' as const,x:20,y:30}};
  await live.input(body);await live.input(body);expect(port.input).toHaveBeenCalledTimes(1);
  await live.close();
  await expect(live.input({...body,requestId:randomUUID()})).rejects.toThrow();
  engine.verificationStream.mockRejectedValueOnce(Object.assign(Error('closed again'),{status:410}));
  await expect(service.openVerificationStream(id,verificationId,()=>{},()=>{})).rejects.toThrow();
  expect(engine.verificationRestart).toHaveBeenCalledTimes(1);
});
it('revokes a replaced live window and stops frames after task identity changes',async()=>{
  const {service,id,engine,store}=await verificationSetup();const verificationId=service.get(id).verification!.id;
  const replaced=vi.fn();const first=await service.openVerificationStream(id,verificationId,()=>{},replaced);
  const port=await engine.verificationStream.mock.results.at(-1)!.value;
  let delivered=0;const second=await service.openVerificationStream(id,verificationId,()=>{delivered++;},()=>{});
  expect(port.close).toHaveBeenCalledTimes(1);expect(replaced).toHaveBeenCalledTimes(1);
  await expect(first.input({requestId:randomUUID(),verificationId,frameId:randomUUID(),action:{kind:'click',x:20,y:30}})).rejects.toThrow();
  store.update(id,{verification:undefined,status:'completed'});
  engine.verificationStream.mock.calls.at(-1)![1]({id:randomUUID(),image:'data:image/jpeg;base64,/9j/2Q==',width:480,height:800});
  expect(delivered).toBe(0);await second.close();
});

it("pauses Google for human verification without feeding challenge data to the model or navigating away", async () => {
  const { service, id, engine, inputs } = await verificationSetup();
  const job = service.get(id);
  expect(job.status).toBe("waiting");
  expect(job.verification).toMatchObject({
    provider: "google",
    origin: "https://www.google.com",
  });
  expect(job.searches?.[0].attempts[0].status).toBe("verification");
  expect(job.sources).toEqual([]);
  expect(job.view).toBeNull();
  expect(engine.navigate).toHaveBeenCalledTimes(1);
  expect(inputs).toHaveLength(1);
  expect(JSON.stringify(job)).not.toContain("private-challenge");
  expect(() => service.refresh(id, randomUUID())).toThrow();
});
it("continues the original search from the verified page and combines both engines", async () => {
  const { service, id, engine } = await verificationSetup();
  const verification = service.get(id).verification!;
  engine.read.mockResolvedValue(googleSearch);
  service.continueVerification(id, {
    requestId: randomUUID(),
    verificationId: verification.id,
    action: "continue",
  });
  await service.idle();
  const job = service.get(id);
  expect(job.status).toBe("completed");
  expect(job.verification).toBeUndefined();
  expect(job.searches).toHaveLength(1);
  expect(job.searches?.[0].attempts.map((a) => a.status)).toEqual([
    "read",
    "read",
  ]);
  expect(job.searches?.[0].results[0].providers).toEqual(["google", "bing"]);
  expect(
    engine.navigate.mock.calls.filter((c) => c[1].includes("google.com")),
  ).toHaveLength(1);
});
it.each(['www.google.com','www.google.com.hk','www.google.co.jp'])('automatically continues only after real search results on %s are readable, and never exposes a challenge to the driver',async(host)=>{
  const {service,id,engine,inputs}=await verificationSetup();const verificationId=service.get(id).verification!.id;
  engine.read.mockResolvedValue({...challenge,url:`https://${host}/sorry/index`});
  expect(await service.verificationCompleted(id,verificationId)).toBeUndefined();expect(inputs).toHaveLength(1);
  engine.read.mockResolvedValue({...googleSearch,url:`https://${host}/search?q=fixture`,elements:[]});
  expect(await service.verificationCompleted(id,verificationId)).toBeUndefined();expect(inputs).toHaveLength(1);
  engine.read.mockResolvedValue({...googleSearch,url:`https://${host}/search?q=fixture`});
  const updated=await service.verificationCompleted(id,verificationId);expect(updated?.status).toBe('queued');
  await service.idle();expect(service.get(id).status).toBe('completed');expect(service.get(id).verification).toBeUndefined();
  expect(engine.verificationInput).not.toHaveBeenCalled();
});
it('resumes a completed verification whose search results all use opaque Google redirects',async()=>{
  const {service,id,engine}=await verificationSetup(),verificationId=service.get(id).verification!.id;
  engine.read.mockResolvedValue({...googleSearch,elements:[{id:'opaque-result',kind:'link',label:'Public reference',href:'https://www.google.com.hk/goto?url=opaque-fixture'}]});
  expect((await service.verificationCompleted(id,verificationId))?.status).toBe('queued');
  await service.idle();expect(service.get(id).status).toBe('completed');expect(service.get(id).verification).toBeUndefined();
  expect(service.get(id).searches?.at(-1)?.attempts[0].status).toBe('read');
});
it("keeps an unfinished challenge waiting and allows explicit Bing-only continuation", async () => {
  const { service, id, engine, inputs } = await verificationSetup();
  const verification = service.get(id).verification!;
  engine.read.mockResolvedValue(challenge);
  service.continueVerification(id, {
    requestId: randomUUID(),
    verificationId: verification.id,
    action: "continue",
  });
  await service.idle();
  expect(service.get(id).status).toBe("waiting");
  expect(service.get(id).verification?.id).toBe(verification.id);
  expect(inputs).toHaveLength(1);
  const body = {
    requestId: randomUUID(),
    verificationId: verification.id,
    action: "skip" as const,
  };
  service.continueVerification(id, body);
  service.continueVerification(id, body);
  await service.idle();
  const job = service.get(id);
  expect(job.status).toBe("completed");
  expect(job.searches?.[0].attempts).toMatchObject([
    { provider: "google", status: "unavailable" },
    { provider: "bing", status: "read" },
  ]);
  expect(job.sources.map((s) => s.id)).toEqual(["bing-page"]);
});
it("scopes verification frames, prevents input replay, and does not persist entered text or image bytes", async () => {
  const { service, id, engine, store } = await verificationSetup();
  const verification = service.get(id).verification!;
  await expect(service.verificationFrame(id, randomUUID())).rejects.toThrow();
  const frame = await service.verificationFrame(id, verification.id);
  expect(frame.verificationId).toBe(verification.id);
  const body = {
    requestId: randomUUID(),
    verificationId: verification.id,
    frameId: frame.id,
    action: { kind: "text" as const, text: "PRIVATE_VERIFY_98451" },
  };
  await service.verificationInput(id, body);
  await service.verificationInput(id, body);
  expect(engine.verificationInput).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(store.record(id))).not.toContain(
    "PRIVATE_VERIFY_98451",
  );
  expect(JSON.stringify(store.record(id))).not.toContain("/9j/fixture");
  await expect(
    service.verificationInput(id, {
      ...body,
      action: { kind: "text", text: "DIFFERENT" },
    }),
  ).rejects.toThrow();
  await service.stop(id);
  expect(service.get(id).verification).toBeUndefined();
  await expect(
    service.verificationFrame(id, verification.id),
  ).rejects.toThrow();
});
it('extends retention for explicit verification input but not automatic frame reads',async()=>{
 const {service,store,id}=await verificationSetup();
 const previous=new Date(Date.now()-29*86400000).toISOString();store.update(id,{lastInteractedAt:previous});
 const verificationId=service.get(id).verification!.id;
 await service.verificationFrame(id,verificationId);expect(store.get(id)?.lastInteractedAt).toBe(previous);
 await service.verificationInput(id,{requestId:randomUUID(),verificationId,frameId:randomUUID(),action:{kind:'click',x:10,y:10}});
 expect(Date.parse(store.get(id)!.lastInteractedAt!)).toBeGreaterThan(Date.parse(previous));
 store.update(id,{lastInteractedAt:previous});await service.restartVerification(id,{requestId:randomUUID(),verificationId});expect(store.get(id)?.lastInteractedAt).not.toBe(previous);
});
it("does not resume while a human input is in flight or return frames after cancellation", async () => {
  const { service, id, engine } = await verificationSetup();
  const verification = service.get(id).verification!;
  let release!: (v: any) => void;
  engine.verificationInput.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const input = service.verificationInput(id, {
    requestId: randomUUID(),
    verificationId: verification.id,
    frameId: randomUUID(),
    action: { kind: "click", x: 10, y: 10 },
  });
  await vi.waitFor(() =>
    expect(engine.verificationInput).toHaveBeenCalledTimes(1),
  );
  expect(() =>
    service.continueVerification(id, {
      requestId: randomUUID(),
      verificationId: verification.id,
      action: "continue",
    }),
  ).toThrow();
  await service.stop(id);
  release({
    id: randomUUID(),
    width: 480,
    height: 800,
    image: "data:image/jpeg;base64,/9j/fixture",
  });
  await expect(input).rejects.toThrow();
  expect(service.get(id).status).toBe("cancelled");
});
it("invalidates old verification receipts after recovery but retains explicit human recovery", async () => {
  const { store, id,service,engine } = await verificationSetup();
  const previous=store.get(id)!.verification!.id;
  store.recover();
  const job = store.get(id)!;
  expect(job.status).toBe("waiting");
  expect(job.verification?.id).toBeTruthy();expect(job.verification?.id).not.toBe(previous);
  expect(job.error).toContain("重新");
  await expect(service.verificationInput(id,{requestId:randomUUID(),verificationId:previous,frameId:randomUUID(),action:{kind:'click',x:1,y:1}})).rejects.toThrow();
  expect(engine.verificationRestart).not.toHaveBeenCalled();expect(engine.verificationInput).not.toHaveBeenCalled();
  await service.restartVerification(id,{requestId:randomUUID(),verificationId:job.verification!.id});
  expect(engine.verificationRestart).toHaveBeenCalledTimes(1);
});
it('preserves a waiting search at graceful shutdown without retaining actionable old receipts',async()=>{
  const {store,service,id,engine}=await verificationSetup();const previous=store.get(id)!.verification!.id;
  await service.close();store.recover();
  expect(store.get(id)?.status).toBe('waiting');expect(store.get(id)?.verification?.id).not.toBe(previous);
  expect(engine.verificationRestart).not.toHaveBeenCalled();expect(engine.verificationInput).not.toHaveBeenCalled();
});

it('keeps verification recoverable when the completion read fails, so the user can still choose Bing',async()=>{
 const {service,id,engine}=await verificationSetup();const verification=service.get(id).verification!;
 engine.read.mockRejectedValueOnce(Error('temporary page read failure'));
 service.continueVerification(id,{requestId:randomUUID(),verificationId:verification.id,action:'continue'});await service.idle();
 expect(service.get(id).status).toBe('waiting');expect(service.get(id).verification?.id).toBe(verification.id);
 service.continueVerification(id,{requestId:randomUUID(),verificationId:verification.id,action:'skip'});await service.idle();expect(service.get(id).status).toBe('completed');
});

it('rejects malformed Unicode verification text before reserving or poisoning redaction state',async()=>{
 const {service,id,engine}=await verificationSetup();const verification=service.get(id).verification!;
 await expect(service.verificationInput(id,{requestId:randomUUID(),verificationId:verification.id,frameId:randomUUID(),action:{kind:'text',text:'\ud800'}})).rejects.toThrow();
 expect(engine.verificationInput).not.toHaveBeenCalled();
 service.continueVerification(id,{requestId:randomUUID(),verificationId:verification.id,action:'skip'});await service.idle();expect(service.get(id).status).toBe('completed');
});

it('hands direct Google navigation to the human without exposing challenge URLs or controls to the model',async()=>{
 const {service,engine,inputs}=await setup([{kind:'navigate',url:'https://www.google.com/search?q=official+manual'},searchPresent]);
 engine.navigate.mockImplementation(async(_id,url)=>url.includes('google.com')?challenge:bingSearch);
 const task=service.start(request());await service.idle();const job=service.get(task.id);
 expect(job.status).toBe('waiting');expect(job.verification).toBeTruthy();expect(job.searches?.[0].query).toBe('official manual');expect(job.sources).toEqual([]);expect(inputs).toHaveLength(1);
 expect(JSON.stringify(job)).not.toContain('private-challenge');
 service.continueVerification(job.id,{requestId:randomUUID(),verificationId:job.verification!.id,action:'skip'});await service.idle();expect(service.get(job.id).status).toBe('completed');
});

it('uses the lightweight read for automatic verification and task resume, retaining legacy fallback elsewhere',async()=>{
  const {service,id,engine}=await verificationSetup(),verificationId=service.get(id).verification!.id;
  (engine as any).readSearch=async()=>({...googleSearch,elements:[{id:'opaque-result',kind:'link',label:'Public reference',href:'https://www.google.com.hk/goto?url=opaque-fixture'}]});
  engine.read.mockRejectedValue(new Error('Heavy interactive read must not run'));
  expect((await service.verificationCompleted(id,verificationId))?.status).toBe('queued');
  await expect.poll(()=>service.get(id).status).toBe('completed');
  expect(service.get(id).verification).toBeUndefined();
});
