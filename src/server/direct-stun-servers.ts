import type {IceServer} from 'node-datachannel';
import {directStunServersSchema} from '../shared/direct-protocol.js';

/** The native string parser misreads bracketed IPv6 as a hostname plus port. */
export function nativeStunServers(value:unknown):IceServer[]{
 return directStunServersSchema.parse(value).map(server=>{
  // Validate first, retaining the shared STUN-only policy and its list/URI limits.
  const [,host,port]=/^stun:(\[[^\]]+\]|[^:]+)(?::([0-9]+))?$/.exec(server)!;
  return {hostname:host.startsWith('[')?host.slice(1,-1):host,port:port===undefined?3478:Number(port)};
 });
}
