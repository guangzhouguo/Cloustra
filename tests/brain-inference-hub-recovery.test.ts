import {expect, it, vi} from 'vitest';
import {requestOwnerInferenceHub} from '../src/server/brain-inference/hub';

const connector = {
  origin: 'https://fixture.invalid',
  basePath: '/computers/00000000-0000-0000-0000-000000000001',
  secret: 'fixture'
};

it.each([
  ['device-state', 502, ''],
  ['supply', 503, '电脑连接服务暂时不可用。'],
  ['supply', 409, '共享模型能力尚未完成核验。']
] as const)('recovers a temporary %s read (%i) on the original connector', async (operation, status, reason) => {
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({error: reason}, {status}))
    .mockResolvedValueOnce(Response.json({available: true}));
  await expect(requestOwnerInferenceHub(connector, operation, {}, send)).resolves.toEqual({available: true});
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
});

it.each(['submit', 'lease-acquire', 'lease-release', 'cancel', 'observe'])('does not replay %s on a gateway failure', async operation => {
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, {status: 503}));
  await expect(requestOwnerInferenceHub(connector, operation, {}, send)).rejects.toMatchObject({status: 503});
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([403, 409, 429])('does not retry a denial, binding conflict or rate limit (%i) or display arbitrary upstream text', async status => {
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({error: 'private debugging context'}, {status}));
  const error = await requestOwnerInferenceHub(connector, 'supply', {}, send).catch(e => e as Error);
  expect(error).toMatchObject({status});
  expect(error.message).not.toContain('private debugging context');
  expect(send).toHaveBeenCalledTimes(1);
});

it('recognizes a definitive no-supply receipt only for admission',async()=>{
  const send=vi.fn<typeof fetch>(async()=>Response.json({code:'group_supply_unavailable'},{status:409}));
  await expect(requestOwnerInferenceHub(connector,'lease-acquire',{},send)).rejects.toMatchObject({code:'group_supply_unavailable'});
  await expect(requestOwnerInferenceHub(connector,'submit',{},send)).rejects.not.toHaveProperty('code');
});

it('bounds retries when the original supply stays offline', async () => {
  const send = vi.fn<typeof fetch>(async () => new Response(null, {status: 504}));
  await expect(requestOwnerInferenceHub(connector, 'supply', {}, send)).rejects.toMatchObject({status: 503});
  expect(send).toHaveBeenCalledTimes(2);
});

it('recovers a dropped status connection but respects cancellation before rechecking', async () => {
  const dropped = new TypeError('fetch failed', {cause: Object.assign(new Error(), {code: 'ECONNRESET'})});
  const send = vi.fn<typeof fetch>().mockRejectedValueOnce(dropped).mockResolvedValueOnce(Response.json({enabled: false}));
  await expect(requestOwnerInferenceHub(connector, 'device-state', {}, send)).resolves.toEqual({enabled: false});
  const controller = new AbortController();
  const cancelled = vi.fn<typeof fetch>(async () => {
    controller.abort();
    throw dropped;
  });
  await expect(requestOwnerInferenceHub(connector, 'device-state', {}, cancelled, controller.signal)).rejects.toBeDefined();
  expect(cancelled).toHaveBeenCalledTimes(1);
});

it.each([['poll',409],['supply',409],['submit',403],['submit',503]] as const)('does not settle work on a rejection code during %s HTTP %i',async(operation,status)=>{
 const send=vi.fn<typeof fetch>(async()=>Response.json({code:'GROUP_CONTEXT_REJECTED_BEFORE_DISPATCH',error:'private detail'},{status}));
 await expect(requestOwnerInferenceHub(connector,operation,{},send)).rejects.toMatchObject({status});
 expect(send).toHaveBeenCalledTimes(1);
});

it.each([{}, {authorized:false}, {authorized:'true'}])('requires an explicit positive gateway grant before authorizing provider output [%j]',async grant=>{
 const send=vi.fn<typeof fetch>(async()=>Response.json(grant));
 await expect(requestOwnerInferenceHub(connector,'authorize',{},send)).rejects.toMatchObject({status:403});
 expect(send).toHaveBeenCalledTimes(1);
});

it('compresses a large submit once on the selected authenticated connector',async()=>{
 const {zstdDecompressSync}=await import('node:zlib');
 const input={requestId:'original',body:{model:'fixture',input:'x'.repeat(9_000_048)}};
 const send=vi.fn<typeof fetch>(async(url,request)=>{
  expect(url).toBe(connector.origin+connector.basePath+'/api/hub/owner-inference');
  const headers=new Headers(request?.headers);
  expect(headers.get('authorization')).toBe('Bearer '+connector.secret);expect(headers.get('content-encoding')).toBe('zstd');
  const decoded=JSON.parse(zstdDecompressSync(request?.body as Uint8Array).toString());
  expect(decoded.operation).toBe('submit');expect(decoded.input.requestId).toBe('original');
  expect(decoded.input.body.input===input.body.input).toBe(true);
  return Response.json({id:'receipt'});
 });
 await expect(requestOwnerInferenceHub(connector,'submit',input,send)).resolves.toEqual({id:'receipt'});
 expect(send).toHaveBeenCalledOnce();
});
