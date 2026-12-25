import {z} from 'zod';
import {credentialMetadata} from './credential-vault.js';
import {personalReference} from './credential-control.js';
import {passwordBinding,websiteOrigin} from './web-passwords.js';

// The old signed action covers only a temporary grant. It must never be
// reinterpreted as a standing decision when a brain is upgraded first.
export const accessDuration=30*60_000;
const mode=z.enum(['default','always']).optional();
export const accessOrigin=z.string().max(2048).refine(value=>websiteOrigin(value)===value);
export const sudoAccount=z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/).refine(v=>v!=='root');
export const accessChange=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('host'),enabled:z.boolean(),mode}).strict(),
  z.object({kind:z.literal('grant'),reference:personalReference,metadata:credentialMetadata,mode}).strict(),
  z.object({kind:z.literal('sudo'),reference:personalReference,account:sudoAccount,mode}).strict(),
  z.object({kind:z.literal('website'),reference:personalReference,origin:accessOrigin,mode:mode.unwrap()}).strict(),
  z.object({kind:z.literal('withdraw'),reference:personalReference,grantId:z.string().uuid()}).strict(),
]);
export const accessChallenge=z.object({
  id:z.string().uuid(),publicKey:z.string().max(640),expiresAt:z.number().int(),binding:passwordBinding,
}).strict();
export const accessStatus=z.object({
  paused:z.boolean(),hostEnabled:z.boolean(),hostSupported:z.boolean(),
  sudoAccount:sudoAccount.optional(),
  hostDefault:z.boolean().optional(),
  continuous:z.literal(true).optional(),
  disabled:z.array(personalReference.shape.id).optional(),
  grants:z.array(z.object({reference:personalReference,grantId:z.string().uuid(),expiresAt:z.number().int().nullable()}).strict()).max(1640),
}).strict();
export type AccessStatus=z.infer<typeof accessStatus>;
export type AccessChange=z.input<typeof accessChange>;
// Sign parsed, canonical fields, including the destination, revision, ephemeral
// encryption key, and ciphertext. No arbitrary signing operation is exposed.
export function accessMessage(challenge:unknown,change:unknown,ciphertext:string){
  return JSON.stringify(['cloustra-keyring-access-v1',accessChallenge.parse(challenge),accessChange.parse(change),ciphertext]);
}
