import {z} from 'zod';

export const APPLICATION_PLUGIN_API=1;
export const APPLICATION_PLUGIN_PACKAGE_LIMIT=16*1024;
const label=(max:number)=>z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001f\u007f]+$/u);
const version=z.string().regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/);
const packageSchema=z.object({
  format:z.literal('cloustra.application-plugin'),
  api:z.literal(APPLICATION_PLUGIN_API),
  id:z.literal('onlyoffice'),
  version,
  adapter:z.literal('onlyoffice'),
  name:label(60),
  description:label(250),
  openWith:z.object({
    label:label(60),
    formats:z.array(z.enum(['docx','xlsx'])).min(1).max(2)
      .refine(formats=>new Set(formats).size===formats.length),
  }).strict(),
}).strict();
export type ApplicationPluginPackage=z.infer<typeof packageSchema>;

export function parseApplicationPluginPackage(input:unknown):ApplicationPluginPackage {
  if(input&&typeof input==='object'&&'api' in input&&input.api!==APPLICATION_PLUGIN_API){
    throw Error(`此插件的 API 版本不兼容。当前云舱支持插件 API ${APPLICATION_PLUGIN_API}。`);
  }
  const result=packageSchema.safeParse(input);
  if(!result.success)throw Error('插件清单无效。请使用支持的 ONLYOFFICE 声明包，并检查版本和文件格式。');
  return result.data;
}

export function comparePackageVersions(left:string,right:string):number {
  const parts=left.split('.').map(Number),other=right.split('.').map(Number);
  for(let index=0;index<parts.length;index++){
    const difference=parts[index]-other[index];
    if(difference)return difference;
  }
  return 0;
}
