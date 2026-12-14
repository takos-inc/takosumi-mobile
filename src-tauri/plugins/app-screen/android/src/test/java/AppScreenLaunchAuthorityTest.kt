package com.takosumi.appscreen

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppScreenLaunchAuthorityTest {
    @Test
    fun unusedRetirementFencesDelayedLaunchWithoutAdoptingALiveProfile() {
        val authority = AppScreenLaunchAuthority<String> { 1 }
        assertFalse(authority.retire("live-profile", "work", liveProfile = true))
        assertTrue(authority.retire("unused-profile", "work", liveProfile = false))
        assertFalse(authority.allow("unused-profile", "work", "key", "delayed"))
        assertFalse(authority.retire("unused-profile", "different", liveProfile = false))
        assertTrue(authority.retire("unused-profile", "work", liveProfile = false))
        assertTrue(authority.allow("new-profile", "work", "new-key", "retry"))
        assertTrue(authority.authorize("new-profile", "work", "new-key", "retry", liveMatches = null))
    }

    @Test
    fun liveReturnConsumesMatchingPermitAndDoesNotLeaveItForAnEvictedTask() {
        val authority = AppScreenLaunchAuthority<String> { 1 }
        assertTrue(authority.allow("profile", "work", "key", "new"))
        assertFalse(authority.authorize("profile", "work", "key", "old", liveMatches = null))
        assertTrue(authority.authorize("profile", "work", "key", "new", liveMatches = true))
        assertFalse(authority.authorize("profile", "work", "key", "new", liveMatches = null))
    }

    @Test
    fun retiredAndExpiredPermitsCannotRestoreAnAppTask() {
        var now = 1L
        val authority = AppScreenLaunchAuthority<String> { now }
        assertFalse(authority.authorize("profile", "work", "key", "request", liveMatches = true))
        assertTrue(authority.allow("profile", "work", "key", "request"))
        now += 30_001
        assertFalse(authority.authorize("profile", "work", "key", "request", liveMatches = null))
        assertTrue(authority.allow("profile", "work", "key", "request"))
        assertTrue(authority.retire("profile", "work", liveProfile = true))
        assertFalse(authority.authorize("profile", "work", "key", "request", liveMatches = true))
    }

    @Test
    fun profilesForScopeListsEveryProfileOwnedByThatScopeOnly() {
        val authority = AppScreenLaunchAuthority<String> { 1 }
        assertTrue(authority.allow("p1", "work", "k1", "r1"))
        assertTrue(authority.allow("p2", "work", "k2", "r2"))
        assertTrue(authority.allow("p3", "personal", "k3", "r3"))
        assertEquals(setOf("p1", "p2"), authority.profilesForScope("work"))
        assertEquals(setOf("p3"), authority.profilesForScope("personal"))
        assertEquals(emptySet<String>(), authority.profilesForScope("unknown"))
    }
}
