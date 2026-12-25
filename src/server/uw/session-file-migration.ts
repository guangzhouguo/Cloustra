import {z} from 'zod';
import type {UwDocuments} from './documents.js';
/** Entry point for explicit enrollment and upgrade of an existing M record. Reads alone never call it. */
export class SessionFileMigration {
 constructor(private options:{documents:Pick<UwDocuments,'migrateSessionSource'>}){}
 async ensure(threadId:string,legacyId:string):Promise<{fileId:string;documentId?:string}>{
  z.string().uuid().parse(threadId);z.string().uuid().parse(legacyId);return this.options.documents.migrateSessionSource(threadId,legacyId);
 }
}
