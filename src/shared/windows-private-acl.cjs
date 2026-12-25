// Windows x64 development host only. Read the DACL on every check. Unexpected
// ACE forms and unavailable APIs return undefined for the PowerShell verifier.
const ffi = require('koffi');
const kernel = ffi.load('kernel32.dll');
const security = ffi.load('advapi32.dll');
const attributes = kernel.func('uint32_t __stdcall GetFileAttributesW(str16)');
const currentProcess = kernel.func('void * __stdcall GetCurrentProcess()');
const closeHandle = kernel.func('int __stdcall CloseHandle(void *)');
const openToken = security.func('int __stdcall OpenProcessToken(void *, uint32_t, _Out_ void **)');
const tokenInfo = security.func('int __stdcall GetTokenInformation(void *, int, void *, uint32_t, _Out_ uint32_t *)');
const fileSecurity = security.func('int __stdcall GetFileSecurityW(str16, uint32_t, void *, uint32_t, _Out_ uint32_t *)');
const validDescriptor = security.func('int __stdcall IsValidSecurityDescriptor(void *)');
const sameSid = security.func('int __stdcall EqualSid(const void *, const void *)');
const wellKnown = security.func('int __stdcall IsWellKnownSid(const void *, int)');
const sidLength = security.func('uint32_t __stdcall GetLengthSid(const void *)');

function processSid() {
  const token = [null];
  if (!openToken(currentProcess(), 8 /* TOKEN_QUERY */, token)) throw Error('Process token unavailable');
  try {
    const user = Buffer.alloc(256), used = [0];
    if (!tokenInfo(token[0], 1 /* TokenUser */, user, user.length, used)) throw Error('User SID unavailable');
    const sid = ffi.decode(user, 'void *');
    const offset = Number(ffi.address(sid) - ffi.address(user));
    if (offset < 0 || offset + 8 > used[0]) throw Error('Invalid token user');
    const length = sidLength(sid);
    if (!length || offset + length > used[0]) throw Error('Invalid token SID');
    return Buffer.from(user.subarray(offset, offset + length));
  } finally { closeHandle(token[0]); }
}

const user = processSid();
const trusted = sid => sameSid(sid, user) || wellKnown(sid, 22 /* LocalSystem */) || wellKnown(sid, 26 /* Administrators */);

// GetFileSecurityW returns a self-relative SECURITY_DESCRIPTOR. Only implement
// ordinary allow/deny ACLs here. The OS validates the descriptor before any
// offsets are read, and each SID must fit inside its owner field or ACE.
function sidAt(bytes, offset, end) {
  if (offset < 20 || offset + 8 > end || bytes[offset] !== 1) return;
  const size = 8 + 4 * bytes[offset + 1];
  if (offset + size <= end) return bytes.subarray(offset, offset + size);
}

module.exports = function privateAcl(path) {
  const flags = attributes(path);
  if (flags === 0xffffffff) return;
  if (flags & 0x400 /* FILE_ATTRIBUTE_REPARSE_POINT */) return false;
  const buffer = Buffer.alloc(8192), used = [0];
  if (!fileSecurity(path, 5 /* OWNER | DACL */, buffer, buffer.length, used)) return;
  if (used[0] < 20 || used[0] > buffer.length || !validDescriptor(buffer)) return;
  const bytes = buffer.subarray(0, used[0]);
  const control = bytes.readUInt16LE(2);
  if ((control & 0x8004) !== 0x8004) return false; // self-relative with DACL
  const owner = sidAt(bytes, bytes.readUInt32LE(4), bytes.length);
  if (!owner || !trusted(owner)) return false;
  const acl = bytes.readUInt32LE(16);
  if (acl < 20 || acl + 8 > bytes.length) return false;
  const end = acl + bytes.readUInt16LE(acl + 2), count = bytes.readUInt16LE(acl + 4);
  if (end > bytes.length) return;
  let pos = acl + 8, ownGrant = false;
  for (let i = 0; i < count; ++i) {
    if (pos + 8 > end) return;
    const type = bytes[pos], size = bytes.readUInt16LE(pos + 2);
    if (type > 1 || size < 16 || pos + size > end) return;
    if (type === 0 /* ACCESS_ALLOWED_ACE */) {
      const sid = sidAt(bytes, pos + 8, pos + size);
      if (!sid || !trusted(sid)) return false;
      if (sameSid(sid, user)) ownGrant = true;
    }
    pos += size;
  }
  return ownGrant;
};
