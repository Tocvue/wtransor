package com.tocvue.wtx.androidprototype

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.UserAgentMetadata
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject

class WebSession(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val keyStore = ApiKeyStore(appContext)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private var started = false
    private var activeRequests = 0
    private var preferenceRevision = 0
    private var injectedPayload: String? = null
    private var isLoggedIn = false

    var cloudEnabled by mutableStateOf(false)
        private set
    var hasAPIKey by mutableStateOf(false)
        private set
    var autoIncoming by mutableStateOf(true)
        private set
    var autoOutgoing by mutableStateOf(true)
        private set
    var outgoingTarget by mutableStateOf("auto")
        private set
    var isLoading by mutableStateOf(true)
        private set
    var canTranslateDraft by mutableStateOf(false)
        private set
    var showsChatBack by mutableStateOf(false)
        private set
    var pageError by mutableStateOf<String?>(null)
        private set
    var notice by mutableStateOf<String?>(null)

    val webView: WebView = createWebView(context)

    init {
        hasAPIKey = keyStore.load() != null
        cloudEnabled = prefs.getBoolean(KEY_CLOUD_ENABLED, false) && hasAPIKey
        autoIncoming = prefs.getBoolean(KEY_AUTO_INCOMING, true)
        autoOutgoing = prefs.getBoolean(KEY_AUTO_OUTGOING, true)
        outgoingTarget = prefs.getString(KEY_OUTGOING_TARGET, "auto") ?: "auto"
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(context: Context): WebView {
        val browser = WebView(context)
        with(browser.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            useWideViewPort = true
            loadWithOverviewMode = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = DESKTOP_CHROME_UA
        }

        if (WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) {
            val metadata = UserAgentMetadata.Builder()
                .setPlatform("macOS")
                .setPlatformVersion("10.15.7")
                .setArchitecture("arm")
                .setBitness(64)
                .setModel("")
                .setMobile(false)
                .setWow64(false)
                .build()
            WebSettingsCompat.setUserAgentMetadata(browser.settings, metadata)
        }

        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(browser, true)

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                browser,
                BRIDGE_NAME,
                setOf(WHATSAPP_ORIGIN)
            ) { view, message, sourceOrigin, isMainFrame, replyProxy ->
                if (view === browser) {
                    handleWebMessage(message, sourceOrigin, isMainFrame, replyProxy)
                }
            }
        }

        browser.webChromeClient = WebChromeClient()
        browser.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                val uri = request.url
                if (isWhatsApp(uri)) return false
                if (request.hasGesture()) {
                    notice = "请在系统浏览器打开聊天里的外部链接。"
                } else {
                    isLoading = false
                    canTranslateDraft = false
                    showsChatBack = false
                    pageError = "WhatsApp Web 没有打开聊天页面。请重新加载。"
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                canTranslateDraft = false
                showsChatBack = false
                isLoading = true
                pageError = null
            }

            override fun onPageFinished(view: WebView, url: String?) {
                isLoading = false
                CookieManager.getInstance().flush()
                val uri = url?.let { Uri.parse(it) }
                if (uri != null && isWhatsApp(uri)) {
                    injectTranslator(view)
                    canTranslateDraft = true
                }
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError
            ) {
                if (!request.isForMainFrame) return
                isLoading = false
                canTranslateDraft = false
                showsChatBack = false
                pageError = "无法打开 WhatsApp Web。请检查网络后重新加载。"
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                isLoading = false
                canTranslateDraft = false
                showsChatBack = false
                pageError = "WhatsApp Web 页面已暂停，请重新加载。"
                return true
            }
        }
        return browser
    }

    fun start() {
        if (started) return
        started = true
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            isLoading = false
            pageError = "当前系统 WebView 版本过旧，请更新 Android System WebView 后重试。"
            return
        }
        val script = readAsset("scripts/content.js")
        val style = readAsset("scripts/styles.css")
        if (script == null || style == null) {
            isLoading = false
            pageError = "应用缺少翻译组件，请重新安装。"
            return
        }
        val quotedStyle = JSONObject.quote(style)
        val injectStyle = """
            (() => {
              if (!document.getElementById('wtx-injected-style')) {
                const style = document.createElement('style');
                style.id = 'wtx-injected-style';
                style.textContent = $quotedStyle;
                (document.head || document.documentElement).append(style);
              }
            })();
        """.trimIndent()
        injectedPayload = "$injectStyle\n$script"
        reload()
    }

    fun reload() {
        isLoading = true
        canTranslateDraft = false
        showsChatBack = false
        pageError = null
        val current = webView.url?.let { Uri.parse(it) }
        if (current != null && isWhatsApp(current)) {
            webView.reload()
        } else {
            webView.loadUrl(START_URL)
        }
    }

    fun onForeground() {
        PairingKeepAliveService.stop(appContext)
    }

    fun onBackground() {
        CookieManager.getInstance().flush()
        if (started && !isLoggedIn && pageError == null) {
            PairingKeepAliveService.start(appContext)
        }
    }

    fun onPause() {
        CookieManager.getInstance().flush()
    }

    fun destroy() {
        PairingKeepAliveService.stop(appContext)
        CookieManager.getInstance().flush()
        scope.cancel()
        webView.stopLoading()
        webView.destroy()
    }

    fun showChatList() {
        webView.evaluateJavascript("globalThis.wtxMobile?.showChatList();", null)
    }

    fun translateDraft() {
        if (!canTranslateDraft) return
        webView.evaluateJavascript(
            """
            (() => {
              if (!globalThis.wtxMobile) return 'missing';
              globalThis.wtxMobile.translateComposer();
              return 'ok';
            })();
            """.trimIndent()
        ) { result ->
            if (result != "\"ok\"") {
                notice = "翻译组件还未加载完成，请重新加载页面后再试。"
            }
        }
    }

    fun saveSettings(
        key: String,
        enabled: Boolean,
        autoIncoming: Boolean,
        autoOutgoing: Boolean,
        outgoingTarget: String
    ) {
        val trimmed = key.trim()
        if (trimmed.isNotEmpty()) {
            keyStore.save(DeepSeekClient.validatedKey(trimmed))
        }
        val hasKey = keyStore.load() != null
        if (enabled && !hasKey) {
            throw PrototypeException("请先输入 DeepSeek API Key。")
        }

        this.hasAPIKey = hasKey
        this.cloudEnabled = enabled
        this.autoIncoming = autoIncoming
        this.autoOutgoing = autoOutgoing
        this.outgoingTarget = outgoingTarget

        prefs.edit()
            .putBoolean(KEY_CLOUD_ENABLED, enabled)
            .putBoolean(KEY_AUTO_INCOMING, autoIncoming)
            .putBoolean(KEY_AUTO_OUTGOING, autoOutgoing)
            .putString(KEY_OUTGOING_TARGET, outgoingTarget)
            .apply()

        updateWebSettings()
    }

    fun removeAPIKey() {
        keyStore.remove()
        saveSettings(
            key = "",
            enabled = false,
            autoIncoming = autoIncoming,
            autoOutgoing = autoOutgoing,
            outgoingTarget = outgoingTarget
        )
    }

    suspend fun testConnection(key: String) {
        val input = key.trim()
        val effectiveKey = if (input.isEmpty()) {
            keyStore.load()
        } else {
            DeepSeekClient.validatedKey(input)
        } ?: throw PrototypeException("请先输入 DeepSeek API Key。")
        DeepSeekClient.test(effectiveKey)
    }

    private fun updateWebSettings() {
        preferenceRevision += 1
        if (!canTranslateDraft) return
        webView.evaluateJavascript("globalThis.wtxMobile?.refreshSettings();", null)
    }

    private fun injectTranslator(view: WebView) {
        val payload = injectedPayload ?: return
        view.evaluateJavascript(payload, null)
    }

    private fun handleWebMessage(
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy
    ) {
        val raw = message.data ?: return
        val req = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return
        }
        val id = req.optString("id", "")
        if (id.isEmpty()) return

        if (!isMainFrame || sourceOrigin.toString() != WHATSAPP_ORIGIN) {
            sendReply(replyProxy, id, JSONObject().put("ok", false).put("error", "页面来源无效。"))
            return
        }

        val type = req.optString("type", "")
        scope.launch {
            val payload = processBridgeRequest(type, req)
            sendReply(replyProxy, id, payload)
        }
    }

    private suspend fun processBridgeRequest(type: String, body: JSONObject): JSONObject {
        return when (type) {
            "loginState" -> {
                isLoggedIn = body.optBoolean("loggedIn", false)
                if (isLoggedIn) PairingKeepAliveService.stop(appContext)
                JSONObject().put("ok", true)
            }

            "compactNavigation" -> {
                if (!body.has("showsChat")) return JSONObject().put("ok", false)
                showsChatBack = body.optBoolean("showsChat", false)
                JSONObject().put("ok", true)
            }

            "settings" -> JSONObject()
                .put("enabled", cloudEnabled)
                .put("autoIncoming", autoIncoming)
                .put("autoOutgoing", autoOutgoing)
                .put("outgoingTarget", outgoingTarget)

            "copy" -> {
                val text = body.optString("text", "")
                if (text.isEmpty() || text.length > 12_000) {
                    return JSONObject().put("ok", false).put("error", "没有可复制的译文。")
                }
                val clipboard = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    ?: return JSONObject().put("ok", false).put("error", "无法访问剪贴板。")
                clipboard.setPrimaryClip(ClipData.newPlainText("WTransor", text))
                JSONObject().put("ok", true)
            }

            "translate", "detectLanguage" -> {
                val key = if (cloudEnabled) keyStore.load() else null
                if (key == null) {
                    return JSONObject().put("ok", false).put("error", "请先在 App 的翻译设置中启用 DeepSeek。")
                }
                val text = body.optString("text", "")
                val context = body.optString("context", "")
                if (text.length !in 2..2_400 || context.length > 900) {
                    return JSONObject().put("ok", false).put("error", "只支持翻译 2–2,400 个字符的文字。")
                }
                if (activeRequests >= 2) {
                    return JSONObject().put("ok", false).put("error", "正在翻译，请稍等片刻再试。")
                }
                activeRequests += 1
                val revision = preferenceRevision
                try {
                    val reply = if (type == "detectLanguage") {
                        val source = DeepSeekClient.detectLanguage(key = key, text = text, context = context)
                        JSONObject().put("ok", true).put("sourceLanguage", source)
                    } else {
                        val source = body.optString("sourceLanguage", "")
                        val target = body.optString("targetLanguage", "")
                        if (source.isEmpty() || target.isEmpty()) {
                            return JSONObject().put("ok", false).put("error", "缺少源语言或目标语言。")
                        }
                        val output = DeepSeekClient.translate(
                            key = key,
                            text = text,
                            context = context,
                            source = source,
                            target = target
                        )
                        JSONObject()
                            .put("ok", true)
                            .put("text", output.text)
                            .put("sourceLanguage", output.sourceLanguage)
                    }
                    if (revision != preferenceRevision) {
                        JSONObject().put("ok", false).put("error", "翻译设置已变化，请重试。")
                    } else {
                        reply
                    }
                } catch (e: Exception) {
                    JSONObject().put("ok", false).put("error", e.message ?: "翻译失败，请稍后重试。")
                } finally {
                    activeRequests -= 1
                }
            }

            else -> JSONObject().put("ok", false).put("error", "无法识别此翻译操作。")
        }
    }

    private fun sendReply(replyProxy: JavaScriptReplyProxy, id: String, payload: JSONObject) {
        try {
            val envelope = JSONObject()
                .put("id", id)
                .put("payload", payload)
                .toString()
            replyProxy.postMessage(envelope)
        } catch (_: Exception) {
            // WebView navigated or closed before reply completed; ignore safely.
        }
    }

    private fun isWhatsApp(uri: Uri): Boolean {
        val port = uri.port
        return uri.scheme == "https" &&
            uri.host == "web.whatsapp.com" &&
            (port == -1 || port == 443) &&
            uri.userInfo == null
    }

    private fun readAsset(path: String): String? {
        return try {
            appContext.assets.open(path).bufferedReader().use { it.readText() }
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        private const val START_URL = "https://web.whatsapp.com/"
        private const val WHATSAPP_ORIGIN = "https://web.whatsapp.com"
        private const val BRIDGE_NAME = "wtxAndroidBridge"
        private const val PREFS_NAME = "wtx_preferences"
        private const val KEY_CLOUD_ENABLED = "cloudEnabled"
        private const val KEY_AUTO_INCOMING = "autoIncoming"
        private const val KEY_AUTO_OUTGOING = "autoOutgoing"
        private const val KEY_OUTGOING_TARGET = "outgoingTarget"
        private const val DESKTOP_CHROME_UA =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
    }
}
