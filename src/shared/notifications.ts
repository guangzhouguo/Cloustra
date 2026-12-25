import {z} from 'zod';
export const notificationKind=z.enum(['completed','failed','input']);
export type NotificationKind=z.infer<typeof notificationKind>;
const timeZone=z.string().min(1).max(80).refine(value=>{try{new Intl.DateTimeFormat('en',{timeZone:value});return true;}catch{return false;}},'时区无效。');
export const notificationPreferences=z.object({
 enabled:z.boolean().default(false),completed:z.boolean().default(true),failed:z.boolean().default(true),input:z.boolean().default(true),showNames:z.boolean().default(true),
 mutedSessions:z.array(z.string().min(1).max(200)).max(500).default([]),
 quiet:z.object({enabled:z.boolean(),start:z.number().int().min(0).max(1439),end:z.number().int().min(0).max(1439),timeZone}).strict().default({enabled:false,start:1320,end:480,timeZone:'UTC'}),
}).strict();
// Explicit optional fields: Zod defaults inside partial() would reset omitted preferences.
export const notificationPreferencesPatch=z.object({enabled:z.boolean().optional(),completed:z.boolean().optional(),failed:z.boolean().optional(),input:z.boolean().optional(),showNames:z.boolean().optional(),mutedSessions:notificationPreferences.shape.mutedSessions.removeDefault().optional(),quiet:notificationPreferences.shape.quiet.removeDefault().optional()}).strict();
export type NotificationPreferences=z.infer<typeof notificationPreferences>;
export const pushSubscriptionSchema=z.object({endpoint:z.string().url().max(4096),expirationTime:z.number().nonnegative().nullable().optional().default(null),keys:z.object({p256dh:z.string().regex(/^[A-Za-z0-9_-]{87}$/),auth:z.string().regex(/^[A-Za-z0-9_-]{22}$/)}).strict()}).strict();
export type PhonePushSubscription=z.infer<typeof pushSubscriptionSchema>;
export const notificationEventSchema=z.object({key:z.string().min(1).max(600),source:z.enum(['codex','zcode','zcode-room','antigravity','butler','uw','discussion','orchestration','personal','test']),sessionId:z.string().min(1).max(200),title:z.string().max(160),runId:z.string().min(1).max(300),inputId:z.string().max(300).optional(),kind:notificationKind,at:z.string().datetime()}).strict();
export type NotificationEvent=z.infer<typeof notificationEventSchema>;
export interface NotificationPayload {version:1;id:string;title:string;body:string;kind:NotificationKind;url:string}
export interface NotificationStatus {subscribed:boolean;preferences:NotificationPreferences;lastSentAt:string|null}
export interface NotificationSettings extends NotificationStatus {available:boolean;publicKey:string;scope:'all';capabilities:string[]}
