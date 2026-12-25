import {syncDirectory} from '../../shared/private-files.mjs';
import {chmodSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {ChatGptError, storageError} from './errors.js';

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  idToken: string;
  expiresAt: number;
  scopes: string[];
}
export interface Registration {
  issuer: string;
  subject: string;
  clientId: string;
  email: string | null;
  tokens?: TokenSet;
}
export interface CredentialState {
  version: 1;
  hostId: string;
  /** Changes only when the active connection is replaced or disconnected. */
  connectionRevision: string;
  /** Changes when pending OAuth work is replaced, independently of active inference. */
  signInRevision: string;
  model: string;
  reasoningEffort: string;
  source: 'chatgpt-plan' | 'api-key' | null;
  apiKey?: string;
  authorizationRejected?: boolean;
  registration?: Registration;
  /** Issued client only; no verified identity or inference credentials yet. */
  pendingRegistration?: {clientId: string};
  verifiedAt: string | null;
  reason: string;
}

/** Atomic secrets plus an OS-released SQLite write lock for rotating refresh tokens.
 * The lock database contains no credentials. Each transaction rereads the JSON so
 * another process's completed refresh is observed before sending a refresh token. */
export class CredentialStore {
  private readonly directory: string;
  private readonly filename: string;
  private database?: DatabaseSync;
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  constructor(directory: string) { this.directory = resolve(directory); this.filename = join(this.directory, 'connection.json'); }

  private initialize(): DatabaseSync {
    if (this.closed) throw storageError();
    if (this.database) return this.database;
    mkdirSync(this.directory, {recursive: true, mode: 0o700});
    const directory = lstatSync(this.directory);
    if (!directory.isDirectory() || directory.isSymbolicLink() || (process.getuid && directory.uid !== process.getuid())) throw storageError();
    chmodSync(this.directory, 0o700);
    const path = join(this.directory, 'credential-lock.sqlite');
    const descriptor = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    try {this.checkFile(descriptor); fchmodSync(descriptor, 0o600);} finally {closeSync(descriptor);}
    this.database = new DatabaseSync(path);
    this.database.exec('PRAGMA busy_timeout = 0');
    return this.database;
  }

  private checkFile(descriptor: number) {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.nlink !== 1 || (process.getuid && info.uid !== process.getuid())) throw storageError();
  }

  private read(): CredentialState {
    let descriptor: number;
    try {descriptor = openSync(this.filename, constants.O_RDONLY | constants.O_NOFOLLOW);}
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return {version: 1, connectionRevision: randomUUID(), signInRevision: randomUUID(), hostId: `urn:uuid:${randomUUID()}`, model: 'gpt-6.1-sol', reasoningEffort: 'medium', source: null, verifiedAt: null, reason: '尚未连接。请在主机浏览器登录 ChatGPT，或配置独立 OpenAI API key。'};
    }
    try {
      this.checkFile(descriptor); fchmodSync(descriptor, 0o600);
      if (fstatSync(descriptor).size > 256 * 1024) throw storageError();
      const value = JSON.parse(readFileSync(descriptor, 'utf8')) as CredentialState;
      if (value.version !== 1 || typeof value.hostId !== 'string' || typeof value.model !== 'string' || typeof value.reasoningEffort !== 'string' || ![null, 'api-key', 'chatgpt-plan'].includes(value.source)) throw storageError();
      // Earlier version-1 files predate cross-process OAuth generation checks.
      if (value.connectionRevision === undefined) value.connectionRevision = 'legacy';
      if (typeof value.connectionRevision !== 'string' || !value.connectionRevision || value.connectionRevision.length > 64) throw storageError();
      if (value.signInRevision === undefined) value.signInRevision = value.connectionRevision;
      if (typeof value.signInRevision !== 'string' || !value.signInRevision || value.signInRevision.length > 64) throw storageError();
      if (value.pendingRegistration && (typeof value.pendingRegistration.clientId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(value.pendingRegistration.clientId) || value.pendingRegistration.clientId === 'dynamic_agent_client')) throw storageError();
      return value;
    } finally {closeSync(descriptor);}
  }

  private save(value: CredentialState) {
    // Refuse symlinks even though rename itself would replace rather than follow one.
    try {const target = lstatSync(this.filename); if (!target.isFile() || target.isSymbolicLink() || target.nlink !== 1) throw storageError();}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
    const path = join(this.directory, `.connection-${randomUUID()}.tmp`);
    let descriptor: number | undefined;
    try {
      descriptor = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      writeFileSync(descriptor, JSON.stringify(value)); fsyncSync(descriptor); closeSync(descriptor); descriptor = undefined;
      renameSync(path, this.filename);
      syncDirectory(this.directory);
    } finally {if (descriptor !== undefined) closeSync(descriptor); try {unlinkSync(path);} catch { /* Already renamed. */ }}
  }

  transaction<T>(action: (state: CredentialState) => Promise<T> | T): Promise<T> {
    const operation = this.tail.then(async () => {
      let database: DatabaseSync | undefined, locked = false;
      try {
        database = this.initialize(); const deadline = Date.now() + 40_000;
        while (!locked) {
          try {database.exec('BEGIN IMMEDIATE'); locked = true;}
          catch (error) {
            if ((error as {errcode?: number}).errcode !== 5 || Date.now() >= deadline) throw storageError();
            await delay(20);
          }
        }
        const state = this.read(), before = JSON.stringify(state);
        const result = await action(state);
        if (JSON.stringify(state) !== before) this.save(state);
        else {try {lstatSync(this.filename);} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') this.save(state); else throw error;}}
        database.exec('COMMIT'); locked = false;
        return result;
      } catch (error) {
        if (error instanceof ChatGptError) throw error;
        throw storageError();
      } finally {if (locked) {try {database?.exec('ROLLBACK');} catch { /* Closing a process also releases the lock. */ }}}
    });
    this.tail = operation.catch(() => {});
    return operation;
  }

  async close() {await this.tail; this.closed = true; this.database?.close(); this.database = undefined;}
}
