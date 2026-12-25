import {z} from 'zod';

export const accountUsername=z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{2,39}$/);
export const ACCOUNT_MAIL_CODE_MINUTES=15;
export const ACCOUNT_HOST_GRANT_MS=600_000;
export const accountEmail=z.string().trim().toLowerCase().max(254).email('请填写有效邮箱。');
export const accountInvitationCode=z.string().max(64).transform(value=>value.trim().replace(/-/g,'').toUpperCase()).pipe(z.string().regex(/^[A-F0-9]{24}$/,'请填写有效激活码。'));
export const accountPassword=z.string().refine(value=>[...value].length>=12&&[...value].length<=128&&new TextEncoder().encode(value).length<=512,'密码须为 12–128 个字符。');
export const accountDeviceName=z.string().trim().min(1).max(80).refine(value=>!/[\x00-\x1f\x7f]/.test(value));
export const accountLoginSchema=z.object({username:z.union([accountEmail,accountUsername]),password:accountPassword,deviceName:accountDeviceName}).strict();
// Older clients may still send an invitation. It never bypasses account-bound activation.
export const accountRegistrationSchema=accountLoginSchema.extend({username:accountEmail,invitationCode:accountInvitationCode.optional()});
export const accountEmailBindingSchema=z.object({email:accountEmail,password:accountPassword}).strict();
export const accountCredential=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const accountRecoverySchema=accountLoginSchema.extend({recoveryCode:accountCredential});
export const accountHostId=z.union([z.string().uuid(),z.literal('main')]);
export interface AccountProfile {id:string;username:string;brainId:string|null;email?:string|null;emailVerified?:boolean;emailActivation?:'ready'|'sending'|'sent'|'failed'|'expired'|'locked';activation?:'pending'|'active';activationExpiresAt?:number|null}
export interface AccountSession {id:string;deviceName:string;createdAt:number;expiresAt:number}
export interface AccountAccess {inboxStart?:string;account:AccountProfile;session:AccountSession;csrfToken:string}
export interface AccountLoginResult extends AccountAccess {token:string;recoveryCode?:string}
export interface AccountRevocation {accountId:string;sessionId?:string;hostId?:string;reason:'session-revoked'|'password-recovered'|'host-removed'}
