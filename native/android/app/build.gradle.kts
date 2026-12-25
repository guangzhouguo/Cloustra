plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }
android {
    namespace = "com.cloustra.sync"
    compileSdk = 36
    sourceSets["main"].java.srcDir("../sync/src/main/java")
    sourceSets["main"].res.srcDir("../sync/src/main/res")
    defaultConfig { applicationId = "com.cloustra.sync.development"; minSdk = 26; targetSdk = 36; versionCode = 3; versionName = "0.1.2" }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    implementation("androidx.documentfile:documentfile:1.1.0")
    testImplementation("junit:junit:4.13.2")
}
