import {z} from 'zod';
/** Private source-client identity, distinct from the daily Chrome extension. */
export const NATIVE_BROWSER_CLIENT_ID='b'.repeat(32);
export const nativeBrowserConnectionSchema=z.object({format:z.literal(1),clientId:z.literal(NATIVE_BROWSER_CLIENT_ID),token:z.string().regex(/^[a-f0-9]{64}$/),endpoint:z.string().refine(value=>{try{const url=new URL(value);return url.protocol==='ws:'&&url.hostname==='127.0.0.1'&&!!url.port&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/api/native/desktop-browser';}catch{return false;}})}).strict();
