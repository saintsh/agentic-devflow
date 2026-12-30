rootProject.name = "kmp-showcase-app"

pluginManagement {
    repositories {
        gradlePluginPortal()
        mavenCentral()
        google()
    }
}

dependencyResolutionManagement {
    repositories {
        mavenCentral()
        google()
    }
}

include(":shared")

if (providers.gradleProperty("enableAndroidApp").orNull?.toBoolean() == true) {
    include(":androidApp")
}
