import {z} from 'zod';

export const priorities=['综合推荐','费用优先','时间优先','舒适优先','少换乘','少步行','风景优先'] as const;
export type TravelPriority=typeof priorities[number];
export const intercityModes=['飞机','高铁','火车','自驾'] as const;
export const localModes=['地铁','公交','机场巴士','打车','步行'] as const;
const options=[...intercityModes,...localModes] as const;
const modes=z.array(z.enum(options)).max(options.length).optional();
export const modePreferences=z.object({preferred:modes,only:modes,excluded:modes}).strict().refine(p=>{
  const choices=[...p.preferred??[],...p.only??[],...p.excluded??[]];
  return new Set(choices).size===choices.length;
},'同一种交通方式只能设置一个偏好。');
export type ModePreferences=z.infer<typeof modePreferences>;
export const tripPreferences=modePreferences.safeExtend({
  priority:z.enum(priorities).optional(),inbound:modePreferences.optional(),
  cars:z.number().int().min(1).max(99).optional(),largeBags:z.number().int().min(0).max(99).optional(),
  taxiWait:z.number().int().min(0).max(180).optional(),maxWalk:z.number().int().min(0).max(50000).optional(),
  maxTransfers:z.number().int().min(0).max(20).optional(),
  direct:z.boolean().optional(),redEyeAvoid:z.boolean().optional(),
});
export type TripPreferences=z.infer<typeof tripPreferences>;
