package com.takosumi.appscreen

/** Process-local authority for isolated app-home profiles. The UI thread owns it. */
internal class AppScreenLaunchAuthority<T : Any>(private val now: () -> Long) {
    private data class Permit<T>(val profile: String, val request: T, val expiresAt: Long)
    private val permits = mutableMapOf<String, Permit<T>>()
    private val scopes = mutableMapOf<String, String>()
    private val retired = mutableSetOf<String>()

    fun allow(profile: String, scope: String, key: String, request: T): Boolean {
        if (isRetired(profile) || (scopes[profile]?.let { it != scope } == true)) return false
        scopes[profile] = scope
        val time = now()
        permits.entries.removeAll { it.value.expiresAt < time }
        permits[key] = Permit(profile, request, time + 30_000L)
        return true
    }

    fun cancel(key: String, request: T) {
        if (permits[key]?.request === request) permits.remove(key)
    }

    fun isRetired(profile: String): Boolean = profile in retired

    fun profilesForScope(scope: String): Set<String> =
        scopes.filterValues { it == scope }.keys.toSet()

    fun authorize(profile: String, scope: String, key: String, request: T, liveMatches: Boolean?): Boolean {
        if (isRetired(profile) || scopes[profile] != scope) return false
        val permit = permits[key]?.takeIf { it.profile == profile && it.request == request }
        if (permit != null) permits.remove(key)
        return liveMatches ?: (permit != null && now() <= permit.expiresAt)
    }

    fun retire(profile: String, scope: String, liveProfile: Boolean): Boolean {
        val owner = scopes[profile]
        if (if (owner == null) liveProfile else owner != scope) return false
        // An unregistered request may still arrive from the shell after its transport failed.
        scopes[profile] = scope
        retired.add(profile)
        permits.entries.removeAll { it.value.profile == profile }
        return true
    }
}
