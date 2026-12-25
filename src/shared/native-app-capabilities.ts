/** Transport capabilities, not account entitlements or proof of a successful write. */
export interface NativeAppCapabilities {
 canRead:boolean;
 canSend:boolean;
 canCreateWork:boolean;
 reason:string;
}
