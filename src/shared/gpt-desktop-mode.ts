export type GptDesktopMode='work'|'codex';
export interface GptDesktopModeView {
  scope:'desktop';
  mode:GptDesktopMode|null;
  revision:string;
  canEdit:boolean;
  reason?:string;
}
export interface GptDesktopModeResult {
  status:'updated'|'unknown';
  view?:GptDesktopModeView;
  message?:string;
}
