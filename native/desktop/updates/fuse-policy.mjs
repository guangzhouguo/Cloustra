// Packaging policy belongs to the immutable shell compatibility fingerprint.
// Content modules must never reopen a Node or inspector entry around verification.
export const fixedShellFuses=Object.freeze({
 RunAsNode:false,
 EnableNodeOptionsEnvironmentVariable:false,
 EnableNodeCliInspectArguments:false,
 EnableEmbeddedAsarIntegrityValidation:true,
 OnlyLoadAppFromAsar:true,
});
