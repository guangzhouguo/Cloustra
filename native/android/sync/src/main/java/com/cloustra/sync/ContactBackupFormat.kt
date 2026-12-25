package com.cloustra.sync

import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

object ContactBackupFormat {
    private val revision = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC)

    /** OEM providers may stamp REV with export time. Use the contact's actual modification time.
     * ISO-8859-1 here is a byte-preserving view; names, photos and quoted-printable data stay intact.
     */
    fun stableRevision(vcard: ByteArray, modifiedAt: Long): ByteArray {
        val lines = vcard.toString(Charsets.ISO_8859_1).replace("\r\n", "\n").replace('\r', '\n').split('\n')
        val result = mutableListOf<String>()
        var skippingRevision = false
        var quotedContinuation = false
        for (line in lines) {
            if (quotedContinuation) {
                if (!skippingRevision) result.add(line)
                quotedContinuation = line.endsWith('=')
                continue
            }
            if (line.startsWith(' ') || line.startsWith('\t')) {
                if (!skippingRevision) result.add(line)
                continue
            }
            val header = line.substringBefore(':')
            val field = header.substringBefore(';').substringAfterLast('.')
            skippingRevision = field.equals("REV", ignoreCase = true)
            quotedContinuation = header.contains("ENCODING=QUOTED-PRINTABLE", ignoreCase = true) && line.endsWith('=')
            result.add(if (skippingRevision) "REV:${revision.format(Instant.ofEpochMilli(modifiedAt.coerceAtLeast(0)))}" else line)
        }
        return (result.joinToString("\r\n").trimEnd('\r', '\n') + "\r\n").toByteArray(Charsets.ISO_8859_1)
    }
}
