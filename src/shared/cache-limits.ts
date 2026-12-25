/** Per browser storage origin, shared by all computer namespaces. These are
 * ceilings for regenerable reads, not reservations or limits on user data.
 * Files have their own 2 GiB allowance. History, editor code and fonts are
 * separately bounded and do not consume the file allowance.
 * Browser-managed HTTP caches and database overhead remain system-managed. */
export const READ_CACHE_LIMITS={
  documents:2*1024*1024*1024,
  history:128*1024*1024,
  documentEntries:8192,
  historyEntries:100,
  historyStartupBytes:12*1024*1024,
} as const;
