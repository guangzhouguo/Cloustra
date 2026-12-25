import {z} from 'zod';

// No places, provider selection, quotes or account identifiers are supplied by the caller.
export const tripWatchRequest=z.strictObject({
  archive:z.string().regex(/^[a-f0-9]{64}$/),id:z.uuid(),version:z.number().int().positive(),
  action:z.enum(['status','start','stop']),
});
export type TripWatchStatus={
  count:number;checking?:boolean;until?:number;next?:number;checked?:number;summary?:string;
};
