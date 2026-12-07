package com.tocvue.wtx.androidprototype

import android.os.Bundle
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Translate
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch

private val WTransorGreen = Color(0xFF1F614A)
private val WTransorAccent = Color(0xFF04B162)

class MainActivity : ComponentActivity() {
    private lateinit var session: WebSession

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        session = WebSession(this)

        setContent {
            MaterialTheme(
                colorScheme = lightColorScheme(
                    primary = WTransorGreen,
                    secondary = WTransorAccent,
                    onPrimary = Color.White
                )
            ) {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    BrowserScreen(session = session)
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        session.onForeground()
    }

    override fun onPause() {
        super.onPause()
        session.onPause()
    }

    override fun onStop() {
        super.onStop()
        session.onBackground()
    }

    override fun onDestroy() {
        session.destroy()
        super.onDestroy()
    }
}

@Composable
private fun BrowserScreen(session: WebSession) {
    var showsSettings by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        session.start()
    }

    BackHandler(enabled = session.showsChatBack) {
        session.showChatList()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(1.dp)
            ) {
                if (session.showsChatBack) {
                    Row(
                        modifier = Modifier
                            .clickable { session.showChatList() }
                            .padding(vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "返回聊天列表",
                            tint = WTransorGreen,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = "聊天列表",
                            fontSize = 15.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = WTransorGreen,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                } else {
                    Text(
                        text = "WTransor",
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Text(
                    text = if (session.cloudEnabled) "DeepSeek 已启用" else "翻译已关闭",
                    fontSize = 11.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1
                )
            }

            Button(
                onClick = {
                    if (session.cloudEnabled) {
                        session.translateDraft()
                    } else {
                        showsSettings = true
                    }
                },
                enabled = !session.cloudEnabled || session.canTranslateDraft,
                colors = ButtonDefaults.buttonColors(
                    containerColor = WTransorGreen,
                    contentColor = Color.White
                ),
                shape = RoundedCornerShape(10.dp),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                modifier = Modifier.height(36.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Translate,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp)
                )
                Spacer(modifier = Modifier.width(5.dp))
                Text(text = "翻译草稿", fontSize = 13.sp, fontWeight = FontWeight.Medium)
            }

            IconButton(
                onClick = { session.reload() },
                modifier = Modifier.size(40.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Refresh,
                    contentDescription = "重新加载"
                )
            }

            IconButton(
                onClick = { showsSettings = true },
                modifier = Modifier.size(40.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Settings,
                    contentDescription = "翻译设置"
                )
            }
        }

        HorizontalDivider()

        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = {
                    session.webView.apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                    }
                }
            )

            if (session.isLoading) {
                LinearProgressIndicator(
                    modifier = Modifier
                        .fillMaxWidth()
                        .align(Alignment.TopCenter),
                    color = WTransorAccent
                )
            }

            val error = session.pageError
            if (error != null) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(MaterialTheme.colorScheme.background)
                        .padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.WifiOff,
                        contentDescription = null,
                        modifier = Modifier.size(48.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = "页面暂不可用",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = error,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Button(
                        onClick = { session.reload() },
                        colors = ButtonDefaults.buttonColors(containerColor = WTransorGreen)
                    ) {
                        Text("重新加载")
                    }
                }
            }
        }
    }

    if (showsSettings) {
        TranslationSettingsDialog(
            session = session,
            onDismiss = { showsSettings = false }
        )
    }

    val noticeText = session.notice
    if (noticeText != null) {
        AlertDialog(
            onDismissRequest = { session.notice = null },
            title = { Text("翻译助手") },
            text = { Text(noticeText) },
            confirmButton = {
                TextButton(onClick = { session.notice = null }) {
                    Text("好")
                }
            }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TranslationSettingsDialog(
    session: WebSession,
    onDismiss: () -> Unit
) {
    val coroutineScope = rememberCoroutineScope()
    var key by remember { mutableStateOf("") }
    var enabled by remember { mutableStateOf(session.cloudEnabled) }
    var autoIncoming by remember { mutableStateOf(session.autoIncoming) }
    var autoOutgoing by remember { mutableStateOf(session.autoOutgoing) }
    var outgoingTarget by remember { mutableStateOf(session.outgoingTarget) }
    var testing by remember { mutableStateOf(false) }
    var testStatus by remember { mutableStateOf<String?>(null) }
    var errorText by remember { mutableStateOf<String?>(null) }
    var targetMenuExpanded by remember { mutableStateOf(false) }

    Dialog(
        onDismissRequest = { if (!testing) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier.fillMaxSize(),
            color = MaterialTheme.colorScheme.background
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .windowInsetsPadding(WindowInsets.safeDrawing)
            ) {
                TopAppBar(
                    title = { Text("翻译设置", fontSize = 18.sp, fontWeight = FontWeight.SemiBold) },
                    navigationIcon = {
                        TextButton(onClick = onDismiss, enabled = !testing) {
                            Text("取消")
                        }
                    },
                    actions = {
                        TextButton(
                            enabled = !testing,
                            onClick = {
                                try {
                                    session.saveSettings(
                                        key = key,
                                        enabled = enabled,
                                        autoIncoming = autoIncoming,
                                        autoOutgoing = autoOutgoing,
                                        outgoingTarget = outgoingTarget
                                    )
                                    onDismiss()
                                } catch (e: Exception) {
                                    errorText = e.message ?: "保存失败，请重试。"
                                }
                            }
                        ) {
                            Text("保存", fontWeight = FontWeight.SemiBold)
                        }
                    }
                )

                HorizontalDivider()

                Column(
                    modifier = Modifier
                        .weight(1f)
                        .verticalScroll(rememberScrollState())
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    Text(
                        text = "DeepSeek API Key",
                        style = MaterialTheme.typography.titleSmall,
                        color = WTransorGreen,
                        fontWeight = FontWeight.SemiBold
                    )

                    OutlinedTextField(
                        value = key,
                        onValueChange = { key = it },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        placeholder = {
                            Text(if (session.hasAPIKey) "已保存，留空沿用" else "输入 API Key")
                        }
                    )

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        OutlinedButton(
                            enabled = !testing && (session.hasAPIKey || key.trim().isNotEmpty()),
                            onClick = {
                                val input = key
                                testing = true
                                testStatus = null
                                coroutineScope.launch {
                                    try {
                                        session.testConnection(input)
                                        testStatus = "DeepSeek 连接成功。"
                                    } catch (e: Exception) {
                                        errorText = e.message ?: "连接测试失败。"
                                    } finally {
                                        testing = false
                                    }
                                }
                            }
                        ) {
                            Text(if (testing) "正在测试…" else "测试连接")
                        }

                        if (session.hasAPIKey) {
                            TextButton(
                                enabled = !testing,
                                colors = ButtonDefaults.textButtonColors(
                                    contentColor = MaterialTheme.colorScheme.error
                                ),
                                onClick = {
                                    try {
                                        session.removeAPIKey()
                                        enabled = false
                                        key = ""
                                        testStatus = null
                                    } catch (e: Exception) {
                                        errorText = e.message ?: "移除失败。"
                                    }
                                }
                            ) {
                                Text("移除已保存的 Key")
                            }
                        }
                    }

                    if (testStatus != null) {
                        Text(
                            text = testStatus!!,
                            style = MaterialTheme.typography.bodySmall,
                            color = WTransorGreen
                        )
                    }

                    Text(
                        text = "API Key 使用系统 Android Keystore 加密保存在本机。测试连接只发送一条固定测试文字。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )

                    HorizontalDivider()

                    SettingToggleRow(
                        title = "启用 DeepSeek 翻译",
                        checked = enabled,
                        enabled = true,
                        onCheckedChange = { enabled = it }
                    )

                    SettingToggleRow(
                        title = "自动翻译收到的外语消息",
                        checked = autoIncoming,
                        enabled = enabled,
                        onCheckedChange = { autoIncoming = it }
                    )

                    SettingToggleRow(
                        title = "自动翻译已发的外语消息",
                        checked = autoOutgoing,
                        enabled = enabled,
                        onCheckedChange = { autoOutgoing = it }
                    )

                    val selectedLabel = if (outgoingTarget == "auto") {
                        "跟随客户语言"
                    } else {
                        DeepSeekClient.languages.firstOrNull { it.code == outgoingTarget }?.title ?: outgoingTarget
                    }

                    Box(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { targetMenuExpanded = true }
                                .padding(vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(text = "草稿回复语言", style = MaterialTheme.typography.bodyLarge)
                            Text(
                                text = "$selectedLabel ▾",
                                style = MaterialTheme.typography.bodyMedium,
                                color = WTransorGreen,
                                fontWeight = FontWeight.Medium
                            )
                        }

                        DropdownMenu(
                            expanded = targetMenuExpanded,
                            onDismissRequest = { targetMenuExpanded = false }
                        ) {
                            DropdownMenuItem(
                                text = { Text("跟随客户语言") },
                                onClick = {
                                    outgoingTarget = "auto"
                                    targetMenuExpanded = false
                                }
                            )
                            DeepSeekClient.languages.forEach { lang ->
                                DropdownMenuItem(
                                    text = { Text(lang.title) },
                                    onClick = {
                                        outgoingTarget = lang.code
                                        targetMenuExpanded = false
                                    }
                                )
                            }
                        }
                    }

                    Text(
                        text = "自动翻译处理当前会话已加载的历史和新消息。待翻译的文字和最多三条上下文会发送给 DeepSeek。草稿在你点击「翻译草稿」后处理，确认回填后由你手动发送。建议使用测试号和虚拟聊天内容。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }

    if (errorText != null) {
        AlertDialog(
            onDismissRequest = { errorText = null },
            title = { Text("翻译设置") },
            text = { Text(errorText!!) },
            confirmButton = {
                TextButton(onClick = { errorText = null }) {
                    Text("好")
                }
            }
        )
    }
}

@Composable
private fun SettingToggleRow(
    title: String,
    checked: Boolean,
    enabled: Boolean,
    onCheckedChange: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.bodyLarge,
            color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f)
        )
        Switch(
            checked = checked,
            enabled = enabled,
            onCheckedChange = onCheckedChange
        )
    }
}
