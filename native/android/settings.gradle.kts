pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS); repositories { google(); mavenCentral() } }
rootProject.name = "CloustraSync"
include(":app")
if (providers.gradleProperty("workspaceUrl").isPresent || providers.gradleProperty("workspaceAccountOrigin").isPresent) include(":workspace")
