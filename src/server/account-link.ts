import {z} from 'zod';
import {computerOriginSchema,computerTokenSchema} from '../shared/computer-connection.js';
/** Only the local authenticated backend accepts this short-lived, account-bound capability. */
export const accountLinkInput=z.object({origin:computerOriginSchema,ticket:computerTokenSchema}).strict();
