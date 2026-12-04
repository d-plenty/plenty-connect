# household-release: cancelled

- commit: c626f8e6976b1193b548d986d821090797036503
- ref: main
- run: https://github.com/plentysoftware/plenty-connect/actions/runs/47420578033
- time: 2026-12-04T20:38:58Z

## Errors
```
```
## End of the log
```
To honour the JVM settings for this build a single-use Daemon process will be forked. For more on this, please refer to https://docs.gradle.org/9.8.2/userguide/gradle_daemon.html#sec:disabling_the_daemon in the Gradle documentation.
Daemon will be stopped at the end of the build 
Type-safe project accessors is an incubating feature.

> Configure project :app
WARNING: The option setting 'android.enableJetifier=true' is deprecated.
The current default is 'false'.
It will be removed in version 10.0 of the Android Gradle plugin.
Add android.sync.suppressAgpWarnings=UNSUPPORTED_PROJECT_OPTION_USE to the gradle.properties file to suppress this warning.

> Configure project :plenty-apps:commons
WARNING: The option setting 'android.enableJetifier=true' is deprecated.
The current default is 'false'.
It will be removed in version 10.0 of the Android Gradle plugin.
Add android.sync.suppressAgpWarnings=UNSUPPORTED_PROJECT_OPTION_USE to the gradle.properties file to suppress this warning.

> Task :app:preBuild UP-TO-DATE
> Task :plenty-apps:commons:preBuild UP-TO-DATE
> Task :app:preFossReleaseBuild UP-TO-DATE
> Task :plenty-apps:commons:preReleaseBuild UP-TO-DATE
> Task :app:mergeFossReleaseJniLibFolders
> Task :plenty-apps:commons:mergeReleaseJniLibFolders
> Task :plenty-apps:commons:mergeReleaseNativeLibs NO-SOURCE
> Task :plenty-apps:commons:copyReleaseJniLibsProjectOnly
> Task :app:checkFossReleaseDuplicateClasses
> Task :plenty-apps:commons:dataBindingMergeDependencyArtifactsRelease
> Task :plenty-apps:commons:generateReleaseResources
> Task :app:dataBindingMergeDependencyArtifactsFossRelease
> Task :app:mergeFossReleaseNativeLibs
> Task :app:generateFossReleaseResources

> Task :app:stripFossReleaseDebugSymbols
Unable to strip the following libraries, packaging them as they are: libandroidx.graphics.path.so. Run with --info option to learn more.

> Task :app:packageFossReleaseResources
> Task :app:extractFossReleaseNativeSymbolTables
> Task :app:generateFossReleaseBuildConfig
> Task :app:mergeFossReleaseNativeDebugMetadata NO-SOURCE
> Task :app:mapFossReleaseSourceSetPaths
> Task :app:javaPreCompileFossRelease
> Task :app:createFossReleaseCompatibleScreenManifests
> Task :app:extractDeepLinksFossRelease
> Task :app:extractProguardFiles
> Task :app:mergeFossReleaseStartupProfile
> Task :app:generateFossReleaseAssets UP-TO-DATE
> Task :app:extractFossReleaseVersionControlInfo
> Task :app:writeFossReleaseAppMetadata
> Task :app:writeFossReleaseSigningConfigVersions
> Task :plenty-apps:commons:packageReleaseResources
> Task :plenty-apps:commons:processReleaseNavigationResources
> Task :plenty-apps:commons:prepareReleaseArtProfile
> Task :plenty-apps:commons:javaPreCompileRelease
> Task :plenty-apps:commons:writeReleaseAarMetadata
> Task :plenty-apps:commons:extractDeepLinksRelease
> Task :plenty-apps:commons:mapReleaseSourceSetPaths

> Task :plenty-apps:commons:processReleaseManifest
/home/runner/work/plenty-connect/plenty-connect/android/plenty-apps/commons/src/main/AndroidManifest.xml:53:5-55:31 Warning:
	uses-permission#android.permission.USE_BIOMETRIC was tagged at AndroidManifest.xml:53 to remove other declarations but no other declaration present
/home/runner/work/plenty-connect/plenty-connect/android/plenty-apps/commons/src/main/AndroidManifest.xml:57:5-59:31 Warning:
	uses-permission#${applicationId}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION was tagged at AndroidManifest.xml:57 to remove other declarations but no other declaration present
/home/runner/work/plenty-connect/plenty-connect/android/plenty-apps/commons/src/main/AndroidManifest.xml:62:5-64:31 Warning:
	uses-permission#com.samsung.android.providers.context.permission.WRITE_USE_APP_FEATURE_SURVEY was tagged at AndroidManifest.xml:62 to remove other declarations but no other declaration present
/home/runner/work/plenty-connect/plenty-connect/android/plenty-apps/commons/src/main/AndroidManifest.xml:91:9-94:57 Warning:
	activity#com.journeyapps.barcodescanner.CaptureActivity@android:screenOrientation was tagged at AndroidManifest.xml:91 to replace other declarations but no other declaration present

> Task :plenty-apps:commons:generateReleaseAssets UP-TO-DATE
> Task :plenty-apps:commons:parseReleaseLocalResources
> Task :plenty-apps:commons:mergeReleaseAssets
> Task :plenty-apps:commons:compileReleaseLibraryResources
> Task :plenty-apps:commons:dataBindingGenBaseClassesRelease
> Task :plenty-apps:commons:generateReleaseRFile
> Task :app:processFossReleaseNavigationResources
> Task :app:mergeFossReleaseArtProfile
> Task :app:parseFossReleaseLocalResources
> Task :app:checkFossReleaseAarMetadata
> Task :app:compileFossReleaseNavigationResources
> Task :app:generateFossReleaseRFile
> Task :app:mergeFossReleaseResources

> Task :app:processFossReleaseMainManifest
/home/runner/work/plenty-connect/plenty-connect/android/app/src/main/AndroidManifest.xml Warning:
	uses-permission#com.samsung.android.providers.context.permission.WRITE_USE_APP_FEATURE_SURVEY was tagged at AndroidManifest.xml:0 to remove other declarations but no other declaration present

> Task :app:dataBindingGenBaseClassesFossRelease
> Task :app:processFossReleaseManifest
> Task :app:mergeFossReleaseAssets
> Task :app:compressFossReleaseAssets
> Task :app:processFossReleaseManifestForPackage
> Task :app:processFossReleaseResources
```
