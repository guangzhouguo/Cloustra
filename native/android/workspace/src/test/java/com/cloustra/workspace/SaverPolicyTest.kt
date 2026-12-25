package com.cloustra.workspace

import org.junit.Assert.*
import org.junit.Test

class SaverPolicyTest {
    @Test fun onlyOldKnownDatesQualify() {
        val now = 100 * SaverPolicy.DAY
        assertTrue(SaverPolicy.due(now - 15 * SaverPolicy.DAY,15,now))
        assertFalse(SaverPolicy.due(now - 15 * SaverPolicy.DAY + 1,15,now))
        assertFalse(SaverPolicy.due(now + 1,15,now))
        assertFalse(SaverPolicy.due(0,15,now))
        assertFalse(SaverPolicy.due(now - 29 * SaverPolicy.DAY,30,now))
        assertFalse(SaverPolicy.due(1,0,now))
    }
    @Test fun anAlbumGrantCannotLeakToItsSiblingOrAnotherVolume() {
        val tree = "primary:DCIM/Camera"
        assertTrue(SaverPolicy.within(tree,"external_primary","DCIM/Camera/"))
        assertTrue(SaverPolicy.within(tree,"external_primary","DCIM/Camera/2024/"))
        assertFalse(SaverPolicy.within(tree,"external_primary","DCIM/Camera-old/"))
        assertFalse(SaverPolicy.within(tree,"external_primary","DCIM/"))
        assertFalse(SaverPolicy.within(tree,"AC12-91FF","DCIM/Camera/"))
        assertFalse(SaverPolicy.within("primary:","external_primary","DCIM/"))
    }
}
