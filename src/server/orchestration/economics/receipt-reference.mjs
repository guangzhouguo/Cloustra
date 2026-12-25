export function receiptReference(actor, tool, requestId) {
  if (tool === 'code_write' || tool === 'code_patch' || tool === 'code_integrate') {
    return `effect:${actor}:${requestId}`;
  }
  if (tool === 'code_test') {
    return `test:${actor}:${requestId}`;
  }
  return null;
}
