import {z} from 'zod';
export const pagesQuery=z.object({pages:z.literal('true').optional()}).strict();
export const collectionQuery=pagesQuery.extend({cursor:z.string().min(1).max(1024).regex(/^[A-Za-z0-9_-]+$/).optional()}).strict();
export interface CollectionPage<T>{items:T[];total:number;nextCursor:string|null}
