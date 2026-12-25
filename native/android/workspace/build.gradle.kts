import java.net.URI

plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }

fun httpsRoot(value: String): String {
    val entry = URI(value)
    require(entry.scheme == "https" && entry.host != null && entry.userInfo == null &&
        entry.port in -1..65535 && entry.port != 0 && entry.rawPath in listOf("", "/") &&
        entry.rawQuery == null && entry.rawFragment == null) { "Expected an HTTPS origin" }
    return entry.resolve("/").toASCIIString()
}
val developmentHost = providers.gradleProperty("workspaceUrl").orNull?.let(::httpsRoot)
val accountOrigin = providers.gradleProperty("workspaceAccountOrigin").orNull?.let(::httpsRoot)

val harnessOutput = layout.buildDirectory.dir("generated/phoneHarness")
val workspaceUiOutput = layout.buildDirectory.dir("generated/workspaceUi")
val paletteOutput = layout.buildDirectory.dir("generated/workspacePalette")
val androidSdk = androidComponents.sdkComponents.sdkDirectory
val prepareWorkspaceUi by tasks.registering(Exec::class) {
    val repo = rootProject.projectDir.resolve("../..")
    workingDir(repo)
    // Vite embeds the source revision in the phone's release information.
    inputs.property("sourceRevision", providers.exec {
        workingDir(repo)
        commandLine("node", "--input-type=module", "-e",
            "import {createRelease} from './scripts/release-lib.mjs'; process.stdout.write(createRelease('.').revision ?? '');")
    }.standardOutput.asText)
    inputs.property("releaseOverride", providers.environmentVariable("BUTLER_BUILD_RELEASE").orElse(""))
    inputs.files(fileTree(repo) {
        include("index.html", "office.html", "package*.json", "vite.config.ts", "src/client/**", "src/shared/**",
            "src/server/*-assets.ts", "public/**", "native/branding/*.png", "native/desktop/*.png", "native/desktop/*.css",
            "native/android/workspace/build-ui.mjs", "scripts/*.mjs", "scripts/*.ts",
            "AGENTS.md", "CONTRIBUTING.md", "docs/friend-development-guide.md")
    })
    outputs.dir(workspaceUiOutput)
    outputs.dir(paletteOutput)
    commandLine("node", "--import", "tsx", "native/android/workspace/build-ui.mjs", workspaceUiOutput.get().asFile, paletteOutput.get().asFile)
}
val preparePhoneHarness by tasks.registering(Exec::class) {
    val repo = rootProject.projectDir.resolve("../..")
    inputs.dir("harness")
    inputs.file(repo.resolve("package-lock.json"))
    outputs.dir(harnessOutput)
    val python = if (System.getProperty("os.name").startsWith("Windows")) "python" else "python3"
    commandLine(python, file("harness/prepare.py"), harnessOutput.get().asFile, androidSdk.get().asFile)
}

android {
    namespace = "com.cloustra.workspace"
    compileSdk = 36
    sourceSets["main"].java.srcDir("../sync/src/main/java")
    sourceSets["main"].res.srcDir("../sync/src/main/res")
    sourceSets["main"].assets.srcDir(harnessOutput.map { it.dir("assets") })
    sourceSets["main"].assets.srcDir(workspaceUiOutput)
    sourceSets["main"].res.srcDir(paletteOutput)
    sourceSets["main"].jniLibs.srcDir(harnessOutput.map { it.dir("jniLibs") })
    packaging.jniLibs.useLegacyPackaging = true
    defaultConfig {
        applicationId = "com.cloustra.workspace"
        testInstrumentationRunner = "com.cloustra.workspace.SaverDeviceChecks"
        minSdk = 26
        targetSdk = 36
        versionCode = 63
        versionName = "0.16.33"
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".development"
            resValue("string", "workspace_label", "云舱工作台·开发版")
            resValue("bool", "workspace_select_host", "false")
            developmentHost?.let { resValue("string", "workspace_url", it) }
        }
        // Keep the installed development identity without enabling app or WebView debugging.
        create("development") {
            initWith(getByName("debug"))
            isDebuggable = false
            matchingFallbacks += "release"
        }
        getByName("release") {
            isDebuggable = false
            resValue("string", "workspace_label", "云舱工作台")
            resValue("bool", "workspace_select_host", "true")
            accountOrigin?.let { resValue("string", "workspace_url", it) }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

tasks.named("preBuild") { dependsOn(preparePhoneHarness, prepareWorkspaceUi) }

androidComponents.beforeVariants { variant ->
    if (variant.buildType in setOf("debug", "development") && developmentHost == null ||
        variant.buildType == "release" && accountOrigin == null) variant.enable = false
}

dependencies {
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    constraints {
        // Run the instrumentation with the same AndroidX library versions as the installed app.
        androidTestImplementation("androidx.annotation:annotation:1.9.1")
        androidTestImplementation("androidx.arch.core:core-runtime:2.2.0")
        androidTestImplementation("androidx.collection:collection:1.4.2")
    }
    implementation("androidx.documentfile:documentfile:1.1.0")
}
