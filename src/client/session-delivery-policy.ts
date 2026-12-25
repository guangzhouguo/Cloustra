/** New App sessions persist on the host. An already claimed legacy request
 * retains its delivery owner until its receipt is reconciled. */
export function useCloudInbox(options:{appOwned:boolean;owner:string|null|undefined;manualDirect:boolean;cloudEnabled:boolean;knownThread:boolean;hasAttachments:boolean;liveSubmitReady?:boolean}):boolean {
 return options.owner==='cloud'||!options.owner&&!options.appOwned&&!options.manualDirect&&options.cloudEnabled&&options.knownThread&&!options.hasAttachments&&!options.liveSubmitReady;
}
