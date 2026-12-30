plugins {
    id("com.android.application")
    kotlin("android")
}

android {
    namespace = "org.example.devflow.checkout"
    compileSdk = 35

    defaultConfig {
        applicationId = "org.example.devflow.checkout"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation(project(":shared"))
}
