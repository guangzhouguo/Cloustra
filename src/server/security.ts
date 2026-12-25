export function isAllowedHost(host: string | undefined): boolean {
  return !!host && /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host);
}
export function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!isAllowedHost(host)) return false;
  return origin === undefined || origin === `http://${host}`;
}
export function redactError(error: unknown, secret?:string): string {
  const raw = error instanceof Error ? error.message : String(error);
  const text=secret?raw.split(secret).join('[密钥已隐藏]'):raw;
  return text.replace(/sk-[A-Za-z0-9_-]+/g, '[密钥已隐藏]')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [已隐藏]')
    .replace(/(x-api-key["':\s=]+)[^\s,;"}]+/gi, '$1[已隐藏]')
    .slice(0, 1200);
}
