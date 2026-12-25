import {z} from 'zod';
export const buildInfoSchema=z.object({
 format:z.literal(1),application:z.literal('mac-butler'),version:z.string().min(1).max(80),
 buildId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/),builtAt:z.string().datetime(),
 revision:z.string().regex(/^[a-f0-9]{7,40}$/).nullable(),apiVersion:z.literal(1),
}).strict();
export type BuildInfo=z.infer<typeof buildInfoSchema>;
export const releaseInfoSchema=buildInfoSchema.extend({
 channel:z.enum(['stable','development']),tag:z.string().regex(/^v\d+\.\d+\.\d+$/).nullable(),
}).refine(value=>value.channel==='stable'?value.tag===`v${value.version}`&&value.revision!==null:value.tag===null);
export type ReleaseInfo=z.infer<typeof releaseInfoSchema>;
export interface PreviewRelease extends BuildInfo {savedAt:string}
export interface PreviewState {enabled:boolean;selected:string|null;releases:PreviewRelease[]}
export interface DeveloperStatus extends PreviewState {
 running:BuildInfo|null;installed:BuildInfo|null;published:BuildInfo|null;
 publicUrl:string|null;previewUrl:string|null;previewNote:string;canManage:boolean;
 previewBuild?:BuildInfo|null;backendInstalled?:BuildInfo|null;
 channels?:{running:ReleaseInfo|null;installed:ReleaseInfo|null;published:ReleaseInfo|null};
}
