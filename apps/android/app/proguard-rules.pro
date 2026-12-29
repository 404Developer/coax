# Called from the web app by name.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
