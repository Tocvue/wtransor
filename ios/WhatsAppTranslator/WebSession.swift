import Combine
import SwiftUI
import WebKit

@MainActor
final class WebSession: NSObject, ObservableObject, WKNavigationDelegate {
    private let startURL = URL(string: "https://web.whatsapp.com/")!
    private let scriptWorld = WKContentWorld.world(name: "TocvueWhatsAppTranslator")
    private let preferences = UserDefaults.standard
    private var started = false
    private var activeRequests = 0
    private var preferenceRevision = 0

    @Published private(set) var cloudEnabled = false
    @Published private(set) var hasAPIKey = false
    @Published private(set) var autoIncoming = true
    @Published private(set) var autoOutgoing = true
    @Published private(set) var outgoingTarget = "auto"
    @Published private(set) var isLoading = true
    @Published private(set) var canTranslateDraft = false
    @Published private(set) var showsChatBack = false
    @Published private(set) var pageError: String?
    @Published var notice: String?

    override init() {
        super.init()
        preferences.register(defaults: ["cloudEnabled": false, "autoIncoming": true, "autoOutgoing": true, "outgoingTarget": "auto"])
        hasAPIKey = APIKeyStore.load() != nil
        cloudEnabled = preferences.bool(forKey: "cloudEnabled") && hasAPIKey
        autoIncoming = preferences.bool(forKey: "autoIncoming")
        autoOutgoing = preferences.bool(forKey: "autoOutgoing")
        outgoingTarget = preferences.string(forKey: "outgoingTarget") ?? "auto"
    }

    private(set) lazy var webView: WKWebView = {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.defaultWebpagePreferences.preferredContentMode = .desktop
        configuration.limitsNavigationsToAppBoundDomains = true
        configuration.allowsInlineMediaPlayback = true
        let controller = configuration.userContentController
        controller.addScriptMessageHandler(WebBridge(session: self), contentWorld: scriptWorld, name: "wtxPrototype")
        let browser = WKWebView(frame: .zero, configuration: configuration)
        // Request Safari's desktop presentation with the WebKit engine the app actually uses.
        // A stock embedded WebKit user agent omits Safari's version token on iPhone.
        browser.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15"
        browser.navigationDelegate = self
        browser.scrollView.keyboardDismissMode = .interactive
        browser.scrollView.bounces = false
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        return browser
    }()

    func start() {
        guard !started else { return }
        started = true
        guard let scriptURL = Bundle.main.url(forResource: "content", withExtension: "js", subdirectory: "Scripts"),
              let styleURL = Bundle.main.url(forResource: "styles", withExtension: "css", subdirectory: "Scripts"),
              let script = try? String(contentsOf: scriptURL, encoding: .utf8),
              let style = try? String(contentsOf: styleURL, encoding: .utf8),
              let encodedStyle = try? JSONEncoder().encode(style) else {
            isLoading = false
            pageError = "原型缺少翻译组件，请重新安装。"
            return
        }

        let injectStyle = """
        (() => {
            const style = document.createElement('style');
            style.textContent = \(String(decoding: encodedStyle, as: UTF8.self));
            (document.head || document.documentElement).append(style);
        })();
        """
        webView.configuration.userContentController.addUserScript(
            WKUserScript(source: injectStyle + "\n" + script, injectionTime: .atDocumentEnd,
                         forMainFrameOnly: true, in: scriptWorld)
        )
        reload()
    }

    func reload() {
        isLoading = true
        canTranslateDraft = false
        showsChatBack = false
        pageError = nil
        if let url = webView.url, isWhatsApp(url) {
            webView.reload()
        } else {
            webView.load(URLRequest(url: startURL))
        }
    }

    func showChatList() async {
        do {
            _ = try await webView.callAsyncJavaScript(
                "globalThis.wtxMobile?.showChatList();", arguments: [:], in: nil, contentWorld: scriptWorld
            )
        } catch {
            notice = "页面已变化，请稍后重试。"
        }
    }

    func translateDraft() async {
        guard canTranslateDraft else { return }
        do {
            let invoked = try await webView.callAsyncJavaScript("""
                if (!globalThis.wtxMobile) return false;
                await globalThis.wtxMobile.translateComposer();
                return true;
                """, arguments: [:], in: nil, contentWorld: scriptWorld) as? Bool
            if invoked != true { notice = "翻译组件还未加载完成，请重新加载页面后再试。" }
        } catch {
            if canTranslateDraft { notice = "页面已变化，请打开聊天后重新翻译。" }
        }
    }

    func saveSettings(key: String, enabled: Bool, autoIncoming: Bool, autoOutgoing: Bool, outgoingTarget: String) throws {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            try APIKeyStore.save(DeepSeek.validatedKey(trimmed))
        }
        let hasKey = APIKeyStore.load() != nil
        guard !enabled || hasKey else { throw PrototypeError.message("请先输入 DeepSeek API Key。") }

        self.hasAPIKey = hasKey
        self.cloudEnabled = enabled
        self.autoIncoming = autoIncoming
        self.autoOutgoing = autoOutgoing
        self.outgoingTarget = outgoingTarget
        preferences.set(enabled, forKey: "cloudEnabled")
        preferences.set(autoIncoming, forKey: "autoIncoming")
        preferences.set(autoOutgoing, forKey: "autoOutgoing")
        preferences.set(outgoingTarget, forKey: "outgoingTarget")
        updateWebSettings()
    }

    func removeAPIKey() throws {
        try APIKeyStore.remove()
        try saveSettings(key: "", enabled: false, autoIncoming: autoIncoming, autoOutgoing: autoOutgoing, outgoingTarget: outgoingTarget)
    }

    func testConnection(key: String) async throws {
        let input = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let key = input.isEmpty ? APIKeyStore.load() : try DeepSeek.validatedKey(input) else {
            throw PrototypeError.message("请先输入 DeepSeek API Key。")
        }
        try await DeepSeek.test(key: key)
    }

    private func updateWebSettings() {
        preferenceRevision += 1
        guard canTranslateDraft else { return }
        Task {
            do {
                _ = try await webView.callAsyncJavaScript("""
                    if (globalThis.wtxMobile) await globalThis.wtxMobile.refreshSettings();
                    """, arguments: [:], in: nil, contentWorld: scriptWorld)
            } catch {
                if canTranslateDraft { notice = "页面暂未收到新的翻译设置，请重新加载。" }
            }
        }
    }

    private func isWhatsApp(_ url: URL) -> Bool {
        url.scheme == "https" && url.host == "web.whatsapp.com"
            && (url.port == nil || url.port == 443) && url.user == nil && url.password == nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let frame = action.targetFrame else { return .cancel }
        guard frame.isMainFrame else { return .allow }
        if let url = action.request.url, isWhatsApp(url) { return .allow }
        if action.navigationType != .linkActivated {
            isLoading = false
            pageError = "WhatsApp Web 没有打开聊天页面。请重新加载。"
        } else {
            notice = "请在系统浏览器打开聊天里的外部链接。"
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        canTranslateDraft = false
        showsChatBack = false
        isLoading = true
        pageError = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isLoading = false
        canTranslateDraft = true
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        reportNavigationError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        reportNavigationError(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        isLoading = false
        canTranslateDraft = false
        showsChatBack = false
        pageError = "WhatsApp Web 页面已暂停，请重新加载。"
    }

    private func reportNavigationError(_ error: Error) {
        let error = error as NSError
        if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
        isLoading = false
        canTranslateDraft = false
        showsChatBack = false
        pageError = "无法打开 WhatsApp Web。请检查网络后重新加载。"
    }

    fileprivate func receive(_ message: WKScriptMessage) async -> [String: Any] {
        let frame = message.frameInfo
        guard message.webView === webView, frame.isMainFrame,
              frame.securityOrigin.protocol == "https", frame.securityOrigin.host == "web.whatsapp.com",
              let url = frame.request.url, isWhatsApp(url),
              let body = message.body as? [String: Any], let type = body["type"] as? String else {
            return ["ok": false, "error": "页面来源无效。"]
        }

        switch type {
        case "compactNavigation":
            guard let showsChat = body["showsChat"] as? Bool else { return ["ok": false] }
            showsChatBack = showsChat
            return ["ok": true]
        case "settings":
            return ["enabled": cloudEnabled, "autoIncoming": autoIncoming, "autoOutgoing": autoOutgoing,
                    "outgoingTarget": outgoingTarget]
        case "copy":
            guard let text = body["text"] as? String, (1...12_000).contains(text.utf16.count) else {
                return ["ok": false, "error": "没有可复制的译文。"]
            }
            UIPasteboard.general.setItems([["public.utf8-plain-text": text]], options: [.localOnly: true])
            return ["ok": true]
        case "translate", "detectLanguage":
            guard cloudEnabled, let key = APIKeyStore.load() else {
                return ["ok": false, "error": "请先在 App 的翻译设置中启用 DeepSeek。"]
            }
            guard let text = body["text"] as? String, (2...2_400).contains(text.utf16.count),
                  let context = body["context"] as? String, context.utf16.count <= 900 else {
                return ["ok": false, "error": "只支持翻译 2–2,400 个字符的文字。"]
            }
            guard activeRequests < 2 else { return ["ok": false, "error": "正在翻译，请稍等片刻再试。"] }
            activeRequests += 1
            defer { activeRequests -= 1 }
            let revision = preferenceRevision
            do {
                let reply: [String: Any]
                if type == "detectLanguage" {
                    let source = try await DeepSeek.detectLanguage(key: key, text: text, context: context)
                    reply = ["ok": true, "sourceLanguage": source]
                } else {
                    guard let source = body["sourceLanguage"] as? String, let target = body["targetLanguage"] as? String else {
                        return ["ok": false, "error": "缺少源语言或目标语言。"]
                    }
                    let output = try await DeepSeek.translate(key: key, text: text, context: context, source: source, target: target)
                    reply = ["ok": true, "text": output.text, "sourceLanguage": output.sourceLanguage]
                }
                guard revision == preferenceRevision else {
                    return ["ok": false, "error": "翻译设置已变化，请重试。"]
                }
                return reply
            } catch {
                return ["ok": false, "error": error.localizedDescription]
            }
        default:
            return ["ok": false, "error": "无法识别此翻译操作。"]
        }
    }
}

@MainActor
private final class WebBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var session: WebSession?

    init(session: WebSession) {
        self.session = session
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let session else { return (nil, "翻译助手已关闭。") }
        return (await session.receive(message), nil)
    }
}
