# WTransor

WhatsApp Web 实时双向翻译移动端原型（iOS & Android）。

## 目录结构

- [`ios/`](ios/README.md)：iOS（Swift / WKWebView）工程，支持折叠屏 / 直板机适配、系统钥匙串存储 DeepSeek API Key 与草稿安全翻译回填。
- [`android/`](android/README.md)：Android（Kotlin / Jetpack Compose + Android WebView）工程，支持 `AndroidKeyStore` 加密存储 API Key、全量历史扫描与草稿翻译预览替换。

## 登录方式说明（WhatsApp 关联设备）

WTransor 基于 WhatsApp Web **「已关联设备（Linked Devices）」** 方式登录，并非替代官方客户端的独立账号登录：

1. **推荐方式（双机扫码）**：建议将 WTransor 安装在**主号以外的另一台手机**上，打开 WTransor 显示二维码后，用主号手机的 WhatsApp「已关联设备」扫码登录，体验最稳定。
2. **单机方式（使用电话号码关联）**：如果主号 WhatsApp 和 WTransor 安装在**同一台手机**上，无法直接用摄像头扫自己的屏幕，可在二维码页面选择**「使用电话号码关联（Link with phone number）」**输入手机号获取 8 位配对码。
   - **重要提示**：单机输入配对码时，需要从后台切换回主号 WhatsApp 确认弹窗；**建议手机具备分屏功能**（让 WTransor 与 WhatsApp 同屏显示），否则切换应用过程中页面可能被系统挂起或重置，导致配对失败。

## 开源说明

本仓库仅包含客户端源码与合成测试夹具（`fixtures/`），不包含签名密钥（`keystore`）与发布包。使用者需自行在应用设置中填入自己的 DeepSeek API Key。

- **iOS 安装说明**：因未上架 App Store，iOS 端需打开 `ios/WhatsAppTranslator.xcodeproj` 后在 Xcode 中使用自己的 Apple ID 自行签名安装（免费个人 Apple ID 证书有效期 7 天，付费开发者账号有效期 1 年）。
- **Android 安装说明**：可在 `android/` 目录执行 `./gradlew assembleDebug` 编译调试包安装，或自行配置签名后构建 Release。

## License

[MIT](LICENSE)
