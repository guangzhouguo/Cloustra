package com.cloustra.workspace

import com.cloustra.sync.SyncStore
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.Closeable

class PhoneBackupStoreTest {
    @Test fun storeIsCloseableEvenWhenThePlatformHelperIsNot() {
        assertTrue(SyncStore::class.java.interfaces.contains(Closeable::class.java))
    }
}
