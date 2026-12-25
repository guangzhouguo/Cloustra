import {createPublicKey, timingSafeEqual, verify, type webcrypto} from 'node:crypto';
import type {Registration, TokenSet} from './credentials.js';
import {ChatGptError, asSafeError} from './errors.js';

export const OPENAI_ISSUER = 'https://auth.openai.com';
export const AUTHORIZE_URL = `${OPENAI_ISSUER}/api/accounts/authorize`;
export const TOKEN_URL = `${OPENAI_ISSUER}/api/accounts/oauth/token`;
export const RESOURCE = 'https://api.openai.com/v1';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
export const REQUESTED_SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const terminalRefreshErrors = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
export const authenticationError = () => new ChatGptError('sign_in_failed', 'ChatGPT 登录无法验证，请在主机浏览器重新发起登录。');
export const hasPlanPermission = (tokens: TokenSet) => tokens.scopes.includes(PLAN_SCOPE) && tokens.scopes.includes('resource.invoke');
export function sameSecret(left: string, right: string): boolean {const a = Buffer.from(left), b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b);}
function record(value: unknown): Record<string, any> {return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};}
async function readJson(response: Response): Promise<Record<string, any>> {
  if (Number(response.headers.get('content-length') ?? 0) > 1024 * 1024) throw authenticationError();
  const text = await response.text(); if (text.length > 1024 * 1024) throw authenticationError();
  try {return record(JSON.parse(text));} catch {throw authenticationError();}
}
function secret(value: unknown): value is string {return typeof value === 'string' && value.length > 0 && value.length <= 32768 && !/\s/.test(value);}

export class OpenAiAuth {
  constructor(private readonly fetcher: typeof fetch) {}
  private async request(url: string, init: RequestInit = {}) {
    try {return await this.fetcher(url, {...init, redirect: 'error', signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000)});}
    catch (error) {throw asSafeError(error);}
  }
  private async discovery(signal?: AbortSignal) {
    const response = await this.request(`${OPENAI_ISSUER}/.well-known/openid-configuration`, {signal});
    if (!response.ok) throw authenticationError();
    const data = await readJson(response);
    if (data.issuer !== OPENAI_ISSUER || data.jwks_uri !== `${OPENAI_ISSUER}/.well-known/jwks.json`) throw authenticationError();
    return data;
  }
  private async identity(token: string, clientId: string, nonce?: string, signal?: AbortSignal): Promise<{subject: string; email: string | null}> {
    if (!secret(token)) throw authenticationError();
    const pieces = token.split('.'); if (pieces.length !== 3 || pieces.some(piece => !/^[a-zA-Z0-9_-]+$/.test(piece))) throw authenticationError();
    let header: Record<string, any>, payload: Record<string, any>;
    try {header = record(JSON.parse(Buffer.from(pieces[0], 'base64url').toString())); payload = record(JSON.parse(Buffer.from(pieces[1], 'base64url').toString()));} catch {throw authenticationError();}
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.crit !== undefined) throw authenticationError();
    const discovery = await this.discovery(signal); const response = await this.request(discovery.jwks_uri, {signal});
    if (!response.ok) throw authenticationError();
    const jwks = await readJson(response);
    const matches = Array.isArray(jwks.keys) ? jwks.keys.filter((key: any) => key.kid === header.kid && key.kty === 'RSA' && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig')) : [];
    if (matches.length !== 1) throw authenticationError();
    try {
      const key = createPublicKey({key: matches[0] as webcrypto.JsonWebKey, format: 'jwk'});
      if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 || !verify('RSA-SHA256', Buffer.from(`${pieces[0]}.${pieces[1]}`), key, Buffer.from(pieces[2], 'base64url'))) throw authenticationError();
    } catch {throw authenticationError();}
    const now = Date.now() / 1000;
    const audience = typeof payload.aud === 'string' ? [payload.aud] : payload.aud;
    if (payload.iss !== OPENAI_ISSUER || !Array.isArray(audience) || !audience.includes(clientId) || (audience.length > 1 && payload.azp !== clientId) || (payload.azp !== undefined && payload.azp !== clientId)
      || typeof payload.exp !== 'number' || payload.exp <= now - 5 || typeof payload.iat !== 'number' || payload.iat > now + 5 || (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf > now + 5))
      || typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 256 || (nonce !== undefined && (typeof payload.nonce !== 'string' || !sameSecret(payload.nonce, nonce)))) throw authenticationError();
    return {subject: payload.sub, email: typeof payload.email === 'string' && payload.email.length <= 254 && !/[\x00-\x1f\x7f]/.test(payload.email) ? payload.email : null};
  }
  private parseTokens(data: Record<string, any>, previous?: TokenSet): TokenSet {
    if (!secret(data.access_token) || !secret(data.refresh_token) || (data.id_token !== undefined && !secret(data.id_token)) || (!previous && !secret(data.id_token)) || String(data.token_type).toLowerCase() !== 'bearer' || !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw authenticationError();
    const scopes = typeof data.scope === 'string' ? data.scope.split(/\s+/).filter(Boolean) : previous?.scopes;
    if (!scopes) throw authenticationError();
    return {accessToken: data.access_token, refreshToken: data.refresh_token, idToken: data.id_token ?? previous!.idToken, expiresAt: Date.now() + data.expires_in * 1000, scopes};
  }
  async exchange(input: {code: string; clientId: string; verifier: string; redirectUri: string; nonce: string; expectedSubject?: string; signal: AbortSignal}): Promise<Registration> {
    const response = await this.request(TOKEN_URL, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded', accept: 'application/json'}, body: new URLSearchParams({grant_type: 'authorization_code', client_id: input.clientId, code: input.code, code_verifier: input.verifier, redirect_uri: input.redirectUri, resource: RESOURCE}), signal: input.signal});
    const data = await readJson(response);
    if (!response.ok) {
      if (data.error === 'invalid_grant') throw new ChatGptError('authorization_code_expired', 'ChatGPT 授权码已失效。已保留客户端注册，请重新发起登录。');
      throw authenticationError();
    }
    const tokens = this.parseTokens(data), identity = await this.identity(tokens.idToken, input.clientId, input.nonce, input.signal);
    if (input.expectedSubject && input.expectedSubject !== identity.subject) throw authenticationError();
    return {issuer: OPENAI_ISSUER, subject: identity.subject, email: identity.email, clientId: input.clientId, tokens};
  }
  async refresh(registration: Registration, signal: AbortSignal): Promise<TokenSet> {
    if (!registration.tokens) throw authenticationError();
    const response = await this.request(TOKEN_URL, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded', accept: 'application/json'}, body: new URLSearchParams({grant_type: 'refresh_token', client_id: registration.clientId, refresh_token: registration.tokens.refreshToken, resource: RESOURCE}), signal});
    const data = await readJson(response);
    if (!response.ok) {
      if (terminalRefreshErrors.has(data.error)) throw new ChatGptError('sign_in_required', 'ChatGPT 授权已失效，请重新登录。');
      if (data.error === 'invalid_client') throw new ChatGptError('invalid_client', 'ChatGPT 客户端注册无效，请检查授权配置。');
      throw new ChatGptError('refresh_unavailable', '暂时无法续期 ChatGPT 授权。凭据已保留，请稍后重试。');
    }
    const tokens = this.parseTokens(data, registration.tokens);
    if (data.id_token !== undefined) {
      const identity = await this.identity(tokens.idToken, registration.clientId, undefined, signal);
      if (identity.subject !== registration.subject) throw authenticationError();
    }
    return tokens;
  }
  async revoke(registration: Registration): Promise<boolean> {
    if (!registration.tokens) return true;
    try {
      const config = await this.discovery();
      if (config.revocation_endpoint !== `${OPENAI_ISSUER}/api/accounts/oauth/revoke`) return false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await this.request(config.revocation_endpoint, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({token: registration.tokens.refreshToken, token_type_hint: 'refresh_token', client_id: registration.clientId})}).catch(() => null);
        if (response?.status === 200) return true;
        if (response && response.status < 500) return false;
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 100));
      }
    } catch { /* Local sign-out must still succeed when OpenAI is unreachable. */ }
    return false;
  }
}
