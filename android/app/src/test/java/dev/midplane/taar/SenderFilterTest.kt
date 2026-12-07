package dev.midplane.taar

import dev.midplane.taar.data.Store
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SenderFilterTest {
    @Test
    fun blankFilterAllowsEverything() {
        assertTrue(Store.matchesSenderFilter("", "SWIGGY", "VM-SWIGGY-S"))
        assertTrue(Store.matchesSenderFilter("  , ", "HDFCBK", "AX-HDFCBK-S"))
    }

    @Test
    fun matchesNormalizedOrRawSender() {
        assertTrue(Store.matchesSenderFilter("hdfcbk", "HDFCBK", "AX-HDFCBK-S"))
        assertTrue(Store.matchesSenderFilter("ICICIB, HDFCBK", "HDFCBK", "VM-HDFCBK"))
        assertTrue(Store.matchesSenderFilter("VM-HDFCBK", "HDFCBK", "VM-HDFCBK"))
        assertTrue(Store.matchesSenderFilter("ACME BANK, HDFCBK", "ACME BANK", "ACME BANK"))
        assertFalse(Store.matchesSenderFilter("HDFCBK", "HDFCBK2", "AX-HDFCBK2-S"))
        assertFalse(Store.matchesSenderFilter("HDFCBK", "SWIGGY", "VM-SWIGGY-S"))
    }
}
