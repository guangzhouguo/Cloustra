import type {
  BrowserSnapshot,
  BrowserVerificationFrame,
  BrowserVerificationInput,
} from "../../shared/browser.js";
export interface BrowserAction {
  snapshotId: string;
  fields: Record<string, string>;
  clickId?: string;
}
export interface BrowserFile {
  id: string;
  name: string;
  size: number;
  path: string;
  mimeType: string;
}
export interface BrowserVerificationStream {
  input(input:Pick<BrowserVerificationInput,'frameId'|'action'>):Promise<void>;
  refresh():Promise<void>;
  close():Promise<void>;
}
export interface BrowserEnginePort {
  verificationStream?(jobId:string,onFrame:(frame:Omit<BrowserVerificationFrame,'verificationId'>)=>void,onError:(error:Error)=>void):Promise<BrowserVerificationStream>;
  verificationRestart?(jobId:string,url:string):Promise<Omit<BrowserVerificationFrame,'verificationId'>>;
  verificationFrame?(
    jobId: string,
  ): Promise<Omit<BrowserVerificationFrame, "verificationId">>;
  verificationInput?(
    jobId: string,
    input: Pick<BrowserVerificationInput, "frameId" | "action">,
  ): Promise<Omit<BrowserVerificationFrame, "verificationId">>;
  navigate(jobId: string, url: string): Promise<BrowserSnapshot>;
  read(jobId: string): Promise<BrowserSnapshot>;
  readSearch?(jobId:string):Promise<BrowserSnapshot|null>;
  act(jobId: string, action: BrowserAction): Promise<BrowserSnapshot>;
  download(
    jobId: string,
    snapshotId: string,
    elementId: string,
  ): Promise<BrowserFile>;
  closePage(jobId: string): Promise<void>;
  close(): Promise<void>;
}
