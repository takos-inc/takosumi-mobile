package com.takosumi.appscreen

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
}
