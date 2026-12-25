plugins {
    id("com.android.application") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.2.21" apply false
}

// The phone product is the full workspace. Keep :app available for explicit sync-only builds.
defaultTasks(when {
    providers.gradleProperty("workspaceUrl").isPresent -> ":workspace:assembleDevelopment"
    providers.gradleProperty("workspaceAccountOrigin").isPresent -> ":workspace:assembleRelease"
    else -> "help"
})
