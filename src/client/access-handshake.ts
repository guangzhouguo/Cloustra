import type { MobileAccess } from './MobileAccess';

/** Serialize pairing against background probes. A stale unpaired probe must not
 * clear the cookie/CSRF generation while a new authorization is arriving. */
export class AccessHandshake {
  private revision = 0;
  private active = true;
  private pairing = false;
  constructor(private ports: {
    read: () => Promise<MobileAccess>;
    commit: (access: MobileAccess) => void;
    pending: (value: boolean) => void;
    error: (cause: unknown) => void;
  }) {}
  activate() { this.active = true; }
  dispose() { this.active = false; this.revision++; this.pairing = false; }
  invalidate() { this.revision++; this.pairing = false; this.ports.pending(false); }
  private current(revision: number) { return this.active && revision === this.revision; }
  private validate(access: MobileAccess) {
    if (!access || !['local', 'remote', 'public'].includes(access.mode) || typeof access.paired !== 'boolean') throw Error('连接状态暂不可用。');
    return access;
  }
  async refresh() {
    if (!this.active || this.pairing) return;
    const revision = ++this.revision;
    try {
      const access = this.validate(await this.ports.read());
      if (this.current(revision)) this.ports.commit(access);
    } catch (cause) { if (this.current(revision)) this.ports.error(cause); }
  }
  async pair(access: MobileAccess, submit: () => Promise<{ paired: boolean }>, connected: () => void) {
    if (!this.active || this.pairing) return;
    this.pairing = true;
    const revision = ++this.revision;
    this.ports.pending(true);
    try {
      const result = await submit();
      if (result?.paired !== true) throw Error('连接尚未确认，请重试。');
      // The authenticated POST is authoritative: do not blank the form and
      // wait for another network round trip before entering the workspace.
      if (this.current(revision)) { this.ports.commit({ ...access, paired: true }); connected(); }
    } catch (cause) {
      if (!this.current(revision)) return;
      // The cookie may have arrived even if the response body was interrupted.
      // Probe once, read-only; never replay a one-use invitation or password POST.
      try {
        const recovered = this.validate(await this.ports.read());
        if (this.current(revision) && recovered.mode === access.mode && recovered.paired) {
          this.ports.commit(recovered); connected(); return;
        }
      } catch { /* Keep the original error and the entered values. */ }
      if (this.current(revision)) this.ports.error(cause);
    } finally {
      if (this.current(revision)) { this.pairing = false; this.ports.pending(false); }
    }
  }
}
