# Household check: org.plentysoftware.connect.debug

## Problems

- CRASH on the main screens (light)
```
e: Process: org.plentysoftware.connect.debug, PID: 6593
12-03 21:09:51.668  6593  6593 E AndroidRuntime: java.lang.RuntimeException: Unable to resume activity {org.plentysoftware.connect.debug/org.plentysoftware.connect.app.AdminActivity}: java.lang.IllegalStateException: The main settings page must be made with SharedPages.main, so every Plenty app's settings are in the same order.
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.ActivityThread.performResumeActivity(ActivityThread.java:4962)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.ActivityThread.handleResumeActivity(ActivityThread.java:4995)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.servertransaction.ResumeActivityItem.execute(ResumeActivityItem.java:57)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.servertransaction.ActivityTransactionItem.execute(ActivityTransactionItem.java:45)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.servertransaction.TransactionExecutor.executeLifecycleState(TransactionExecutor.java:180)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.servertransaction.TransactionExecutor.execute(TransactionExecutor.java:98)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.ActivityThread$H.handleMessage(ActivityThread.java:2443)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.os.Handler.dispatchMessage(Handler.java:106)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.os.Looper.loopOnce(Looper.java:205)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.os.Looper.loop(Looper.java:294)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.ActivityThread.main(ActivityThread.java:8177)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at java.lang.reflect.Method.invoke(Native Method)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at com.android.internal.os.RuntimeInit$MethodAndArgsCaller.run(RuntimeInit.java:552)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at com.android.internal.os.ZygoteInit.main(ZygoteInit.java:971)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: Caused by: java.lang.IllegalStateException: The main settings page must be made with SharedPages.main, so every Plenty app's settings are in the same order.
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at org.plentysoftware.settings.PlentySettingsScreen.onResume(PlentySettingsScreen.kt:82)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at org.plentysoftware.connect.app.AdminActivity.onResume(AdminActivity.kt:71)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.Instrumentation.callActivityOnResume(Instrumentation.java:1603)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.Activity.performResume(Activity.java:8743)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	at android.app.ActivityThread.performResumeActivity(ActivityThread.java:4952)
12-03 21:09:51.668  6593  6593 E AndroidRuntime: 	... 13 more

```
- CRASH after tapping **Settings > Run the server**
```
e: Process: org.plentysoftware.connect.debug, PID: 6992
12-03 21:10:06.771  6992  6992 E AndroidRuntime: java.lang.RuntimeException: Unable to resume activity {org.plentysoftware.connect.debug/org.plentysoftware.connect.app.AdminActivity}: java.lang.IllegalStateException: The main settings page must be made with SharedPages.main, so every Plenty app's settings are in the same order.
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.ActivityThread.performResumeActivity(ActivityThread.java:4962)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.ActivityThread.handleResumeActivity(ActivityThread.java:4995)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.servertransaction.ResumeActivityItem.execute(ResumeActivityItem.java:57)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.servertransaction.ActivityTransactionItem.execute(ActivityTransactionItem.java:45)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.servertransaction.TransactionExecutor.executeLifecycleState(TransactionExecutor.java:180)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.servertransaction.TransactionExecutor.execute(TransactionExecutor.java:98)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.ActivityThread$H.handleMessage(ActivityThread.java:2443)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.os.Handler.dispatchMessage(Handler.java:106)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.os.Looper.loopOnce(Looper.java:205)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.os.Looper.loop(Looper.java:294)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.ActivityThread.main(ActivityThread.java:8177)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at java.lang.reflect.Method.invoke(Native Method)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at com.android.internal.os.RuntimeInit$MethodAndArgsCaller.run(RuntimeInit.java:552)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at com.android.internal.os.ZygoteInit.main(ZygoteInit.java:971)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: Caused by: java.lang.IllegalStateException: The main settings page must be made with SharedPages.main, so every Plenty app's settings are in the same order.
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at org.plentysoftware.settings.PlentySettingsScreen.onResume(PlentySettingsScreen.kt:82)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at org.plentysoftware.connect.app.AdminActivity.onResume(AdminActivity.kt:71)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.Instrumentation.callActivityOnResume(Instrumentation.java:1603)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.Activity.performResume(Activity.java:8743)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	at android.app.ActivityThread.performResumeActivity(ActivityThread.java:4952)
12-03 21:10:06.771  6992  6992 E AndroidRuntime: 	... 13 more

```

## light


![light: first open 1](shots/001-light-first-open-1.png)  
light: first open 1

![light: first open 2](shots/002-light-first-open-2.png)  
light: first open 2

![light: first open 3](shots/003-light-first-open-3.png)  
light: first open 3

![light: first open 4](shots/004-light-first-open-4.png)  
light: first open 4

![light: first open 5](shots/005-light-first-open-5.png)  
light: first open 5

![light: joining the household](shots/006-light-joining-the-household.png)  
light: joining the household

![light: joined](shots/007-light-joined.png)  
light: joined

- joined the test household (light)

![light (joined): first open 1](shots/008-light-joined-first-open-1.png)  
light (joined): first open 1

![light: main screen](shots/009-light-main-screen.png)  
light: main screen

![light: tab Open](shots/010-light-tab-open.png)  
light: tab Open

![light: settings](shots/011-light-settings.png)  
light: settings

- Settings > Run the server: **crashed**
# The test household

- Declan (admin): the app on the emulator joins as him.
- Sam: shares a calendar (Sam's footy), a note (Holiday ideas) and a list (Camping gear) with Declan, can edit;
  keeps a diary note and a text to himself (Declan must not see them).
- The household: Family calendar (with Dinner at Nan's), School terms (a calendar link, from the server),
  Groceries list, a Wi-Fi note (view only), Aunty May (a family contact), a library card in Wallet.
- Declan's old phone (removed from the server): one of each thing for every app, "From your old phone (…)". They must come back.
- Declan's work phone (still on the server): one of each, "From your other phone (…)". They stay that phone's.

## Server log
```
plenty-connect: not set up yet. Open the web page and use this setup code: TEST-HOUS-EHLD
Plenty Connect 0.10.0 on port 8787, data in /tmp/household-T2JGZU
```
