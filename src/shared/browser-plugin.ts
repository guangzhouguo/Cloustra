export type BrowserPluginStatus={available:boolean;state:'not-configured'|'ready'|'starting'|'running'|'failed';origin?:string;certificateSha256?:string};
export type BrowserPluginOpenResult={url:string;expiresAt:string};
