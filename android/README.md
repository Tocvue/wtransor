# WTransor（Android 原型）

面向普通直板安卓机的 WhatsApp Web 实时翻译原型，使用 Kotlin + Jetpack Compose（Material 3）+ Android WebView 构建，工程与 `iPhonePrototype` 完全独立存放。

- **应用名称**：`WTransor`
- **包名（Application ID）**：`com.tocvue.wtx.androidprototype`
- **版本**：`0.1.3`（`versionCode = 1`）
- **系统要求**：Android 10（API 29）及以上，依赖系统 Android System WebView

## 核心能力

1. **全量历史 + 上滑加载翻译**：按从新到旧扫描当前已加载的全部非中文消息（无“最近 8 条”限制），上滑加载更早消息后自动继续扫描。
2. **精准方向识别**：优先 `.message-in`/`.message-out`，其次新版 WhatsApp Web `[data-testid="msg-container"]` 直接父级纵向 flex 的 `align-items: flex-start`/`flex-end`，再几何回退；方向不明确时不冒充客户消息。
3. **草稿翻译安全流**：仅根据真正收到的客户消息推断回复语种（忽略自己已发消息、未知方向与引用块）；点击顶部「翻译草稿」展示预览，确认替换后输入框仅保留译文，绝不自动发送。
4. **直板机体验**：窄屏自动切换全屏聊天列表 / 全屏会话，支持顶部「聊天列表」与系统返回键回到列表；软键盘弹起自动避让预览浮层。
5. **安全存储与域白名单**：API Key 使用 `AndroidKeyStore`（AES-256-GCM）加密存储于本机；WebView 主框架与 `WebMessageListener` 仅限 `https://web.whatsapp.com`。

## 本地构建与安装

```bash
# 运行 Node 合成夹具
node fixtures/run-fixtures.mjs

# 编译 Debug APK
./gradlew assembleDebug

# 连接安卓手机增量覆盖安装（保留登录态与设置）
adb install -r app/build/outputs/apk/debug/app-debug.apk
```
