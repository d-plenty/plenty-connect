# household: cancelled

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
> Task :app:preFossDebugBuild UP-TO-DATE
> Task :plenty-apps:commons:preDebugBuild UP-TO-DATE
> Task :app:mergeFossDebugNativeDebugMetadata NO-SOURCE
> Task :plenty-apps:commons:generateDebugResources
> Task :app:dataBindingMergeDependencyArtifactsFossDebug
> Task :app:generateFossDebugResources
> Task :app:packageFossDebugResources
> Task :app:generateFossDebugBuildConfig
> Task :app:generateFossDebugAssets UP-TO-DATE
> Task :app:javaPreCompileFossDebug
> Task :plenty-apps:commons:packageDebugResources
> Task :plenty-apps:commons:processDebugNavigationResources
> Task :plenty-apps:commons:dataBindingMergeDependencyArtifactsDebug
> Task :plenty-apps:commons:generateDebugAssets UP-TO-DATE
> Task :plenty-apps:commons:javaPreCompileDebug
> Task :plenty-apps:commons:mergeDebugAssets
> Task :plenty-apps:commons:writeDebugAarMetadata
> Task :plenty-apps:commons:extractDeepLinksDebug
> Task :plenty-apps:commons:mapDebugSourceSetPaths

> Task :plenty-apps:commons:processDebugManifest
/home/runner/work/plenty-connect/plenty-connect/android/plenty-apps/commons/src/main/AndroidManifest.xml:53:5-55:31 Warning:
	uses-permission#android.permission.USE_BIOMETRIC was tagged at AndroidManifest.xml:53 to remove other declarations but no other declaration present
/home/runner/work/plenty-connect/plenty-connect/android/plenty-apps/commons/src/main/AndroidManifest.xml:57:5-59:31 Warning:
	uses-permission#${applicationId}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION was tagged at AndroidManifest.xml:57 to remove other declarations but no other declaration present
/home/runner/work/plenty-connect/plenty-connect/android/plenty-apps/commons/src/main/AndroidManifest.xml:62:5-64:31 Warning:
	uses-permission#com.samsung.android.providers.context.permission.WRITE_USE_APP_FEATURE_SURVEY was tagged at AndroidManifest.xml:62 to remove other declarations but no other declaration present
/home/runner/work/plenty-connect/plenty-connect/android/plenty-apps/commons/src/main/AndroidManifest.xml:91:9-94:57 Warning:
	activity#com.journeyapps.barcodescanner.CaptureActivity@android:screenOrientation was tagged at AndroidManifest.xml:91 to replace other declarations but no other declaration present

> Task :plenty-apps:commons:parseDebugLocalResources
> Task :plenty-apps:commons:mergeDebugJniLibFolders
> Task :plenty-apps:commons:compileDebugLibraryResources
> Task :plenty-apps:commons:dataBindingGenBaseClassesDebug
> Task :plenty-apps:commons:mergeDebugNativeLibs NO-SOURCE
> Task :plenty-apps:commons:copyDebugJniLibsProjectOnly
> Task :plenty-apps:commons:generateDebugRFile
```
