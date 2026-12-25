// Local failure evidence only: never retain an error message, URL, credentials,
// input, or arbitrary helper fields. This does not authorize or reject a job.
const kinds=['connect_timeout','timeout','tls','proxy','connect','builder','body','request','unknown'] as const;
const causes=['connection_refused','connection_reset','connection_aborted','not_connected','broken_pipe','timed_out','unexpected_eof','io_other','incomplete_message','deadline','tls_certificate','tls_hostname','tls_protocol','tls_alert','tls_handshake_eof','tls_other'] as const;
export function nativeTransportDiagnostic(value:unknown){
 if(!value||typeof value!=='object'||Array.isArray(value))return;
 const v=value as Record<string,unknown>;
 if(v.stage!=='response_headers'||typeof v.kind!=='string'||!kinds.includes(v.kind as typeof kinds[number])||
  typeof v.elapsedMs!=='number'||!Number.isSafeInteger(v.elapsedMs)||v.elapsedMs<0||v.elapsedMs>86_400_000||!Array.isArray(v.causes)||v.causes.length>12)return;
 return {stage:'response_headers' as const,kind:v.kind,elapsedMs:v.elapsedMs,
  ...(typeof v.preSend==='boolean'?{preSend:v.preSend&&v.causes.every(c=>typeof c==='string'&&causes.includes(c as typeof causes[number]))}:{}),
  causes:[...new Set(v.causes.filter((c):c is typeof causes[number]=>typeof c==='string'&&causes.includes(c as typeof causes[number])))]};
}
export function retryableTlsHandshake(value:ReturnType<typeof nativeTransportDiagnostic>){
 const transient=['tls_handshake_eof','connection_reset','connection_aborted','unexpected_eof'];
 return value?.kind==='tls'&&value.preSend===true&&value.causes.length>0&&value.causes.every(c=>transient.includes(c));
}
