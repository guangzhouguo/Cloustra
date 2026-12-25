import type {ReleaseInfo} from '../shared/build-info';

// A remote host can advertise more capabilities than this client exposes.
declare const __BUTLER_RELEASE__: ReleaseInfo;
export const workspaceRelease = typeof __BUTLER_RELEASE__ === 'undefined' ? null : __BUTLER_RELEASE__;
export const stableWorkspace = workspaceRelease?.channel === 'stable';
