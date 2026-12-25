/** Windows cannot delete SQLite files while application-owned handles are open. */
export async function closeTestApp(app:{locals:Record<string,any>}){
 await app.locals.closeCopilot?.();
 await app.locals.closeUploadTransfers?.();
 await app.locals.closeCredentialVault?.();
 await app.locals.closeSponsoredAgents?.();
 await app.locals.closeMspaceShares?.();
 await app.locals.closeFriends?.();
 await app.locals.closeSocialAgent?.();
}
