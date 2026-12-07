import SwiftUI
import WebKit

@main
struct WhatsAppTranslatorApp: App {
    var body: some Scene {
        WindowGroup { BrowserScreen() }
    }
}

private struct BrowserScreen: View {
    @StateObject private var session = WebSession()
    @State private var showsSettings = false

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    if session.showsChatBack {
                        Button {
                            Task { await session.showChatList() }
                        } label: {
                            Label("聊天列表", systemImage: "chevron.left")
                                .font(.subheadline.weight(.semibold))
                        }
                        .accessibilityLabel("返回聊天列表")
                    } else {
                        Text("WhatsApp Web").font(.subheadline.weight(.semibold))
                    }
                    Text(session.cloudEnabled ? "DeepSeek 已启用" : "翻译已关闭")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                Button {
                    if session.cloudEnabled {
                        Task { await session.translateDraft() }
                    } else {
                        showsSettings = true
                    }
                } label: {
                    Label("翻译草稿", systemImage: "character.bubble")
                        .font(.subheadline.weight(.medium))
                        .padding(.vertical, 5)
                }
                .buttonStyle(.borderedProminent)
                .foregroundStyle(.white)
                .tint(Color(red: 0.12, green: 0.38, blue: 0.29))
                .disabled(session.cloudEnabled && !session.canTranslateDraft)

                Button {
                    session.reload()
                } label: {
                    Image(systemName: "arrow.clockwise").frame(minWidth: 28, minHeight: 44)
                }
                .accessibilityLabel("重新加载")

                Button {
                    showsSettings = true
                } label: {
                    Image(systemName: "gearshape").frame(minWidth: 28, minHeight: 44)
                }
                .accessibilityLabel("翻译设置")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 3)
            Divider()

            BrowserView(session: session)
                .overlay(alignment: .top) {
                    if session.isLoading { ProgressView().frame(maxWidth: .infinity).padding(.top, 16) }
                }
                .overlay {
                    if let error = session.pageError {
                        ContentUnavailableView {
                            Label("页面暂不可用", systemImage: "wifi.exclamationmark")
                        } description: {
                            Text(error)
                        } actions: {
                            Button("重新加载") { session.reload() }.buttonStyle(.borderedProminent)
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(.background)
                    }
                }
        }
        .foregroundStyle(.primary)
        .background(.background)
        .task { session.start() }
        .sheet(isPresented: $showsSettings) { TranslationSettings(session: session) }
        .alert("翻译助手", isPresented: Binding(
            get: { session.notice != nil },
            set: { if !$0 { session.notice = nil } }
        )) {
            Button("好", role: .cancel) { session.notice = nil }
        } message: {
            Text(session.notice ?? "")
        }
    }
}

private struct BrowserView: UIViewRepresentable {
    let session: WebSession

    func makeUIView(context: Context) -> WKWebView { session.webView }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

private struct TranslationSettings: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var session: WebSession
    @State private var key = ""
    @State private var enabled: Bool
    @State private var autoIncoming: Bool
    @State private var autoOutgoing: Bool
    @State private var outgoingTarget: String
    @State private var testing = false
    @State private var testStatus: String?
    @State private var error: String?

    init(session: WebSession) {
        self.session = session
        _enabled = State(initialValue: session.cloudEnabled)
        _autoIncoming = State(initialValue: session.autoIncoming)
        _autoOutgoing = State(initialValue: session.autoOutgoing)
        _outgoingTarget = State(initialValue: session.outgoingTarget)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField(session.hasAPIKey ? "已保存，留空沿用" : "输入 API Key", text: $key)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("DeepSeek API Key")
                    Button(testing ? "正在测试…" : "测试连接") {
                        let input = key
                        testing = true
                        testStatus = nil
                        Task {
                            defer { testing = false }
                            do {
                                try await session.testConnection(key: input)
                                testStatus = "DeepSeek 连接成功。"
                            } catch {
                                self.error = error.localizedDescription
                            }
                        }
                    }
                    .disabled(testing || (!session.hasAPIKey && key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                    if let testStatus { Text(testStatus).font(.footnote).foregroundStyle(.secondary) }
                    if session.hasAPIKey {
                        Button("移除已保存的 API Key", role: .destructive) {
                            do {
                                try session.removeAPIKey()
                                enabled = false
                                key = ""
                                testStatus = nil
                            } catch {
                                self.error = error.localizedDescription
                            }
                        }
                        .disabled(testing)
                    }
                } header: {
                    Text("DeepSeek API Key")
                } footer: {
                    Text("API Key 保存在此设备。测试连接只发送一条固定测试文字。")
                }

                Section {
                    Toggle("启用 DeepSeek 翻译", isOn: $enabled)
                    Toggle("自动翻译收到的外语消息", isOn: $autoIncoming).disabled(!enabled)
                    Toggle("自动翻译已发的外语消息", isOn: $autoOutgoing).disabled(!enabled)
                    Picker("草稿回复语言", selection: $outgoingTarget) {
                        Text("跟随客户语言").tag("auto")
                        ForEach(DeepSeek.languages, id: \.code) { language in
                            Text(language.title).tag(language.code)
                        }
                    }
                } footer: {
                    Text("自动翻译处理当前会话已加载的历史和新消息。待翻译的文字和最多三条上下文会发送给 DeepSeek。草稿在你点击「翻译草稿」后处理，确认回填后由你手动发送。建议使用测试号和虚拟聊天内容。")
                }
            }
            .navigationTitle("翻译设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        do {
                            try session.saveSettings(key: key, enabled: enabled,
                                                     autoIncoming: autoIncoming, autoOutgoing: autoOutgoing, outgoingTarget: outgoingTarget)
                            dismiss()
                        } catch {
                            self.error = error.localizedDescription
                        }
                    }
                    .disabled(testing)
                }
            }
            .alert("翻译设置", isPresented: Binding(
                get: { error != nil },
                set: { if !$0 { error = nil } }
            )) {
                Button("好", role: .cancel) { error = nil }
            } message: {
                Text(error ?? "")
            }
        }
    }
}
