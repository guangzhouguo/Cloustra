import {z} from 'zod';
export const officeStyleSchema=z.object({bold:z.boolean().optional(),italic:z.boolean().optional(),fontColor:z.string().regex(/^[0-9A-Fa-f]{6}$/).optional(),fillColor:z.string().regex(/^[0-9A-Fa-f]{6}$/).optional(),numberFormat:z.string().max(200).optional(),alignment:z.enum(['left','center','right']).optional(),wrapText:z.boolean().optional()}).strict();
export type OfficeCellStyle=z.infer<typeof officeStyleSchema>;
