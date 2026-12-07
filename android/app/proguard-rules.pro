# Keep WTransor application classes and WebView bridge callbacks intact
-keep class com.tocvue.wtx.androidprototype.** { *; }
-keep class androidx.webkit.** { *; }
-dontwarn org.chromium.**
