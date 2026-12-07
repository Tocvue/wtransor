package com.tocvue.wtx.androidprototype

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the WebView process & WebSocket alive in foreground priority briefly
 * while the user switches to official WhatsApp on the same phone to enter the
 * 8-digit pairing code. Automatically stops on return, login completion, or timeout.
 */
class PairingKeepAliveService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val autoStopRunnable = Runnable { stopSelf() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ensureNotificationChannel()
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            this.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("WTransor 正在保持登录配对连接")
            .setContentText("请在 WhatsApp 输入 8 位配对码后返回 WTransor")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(pendingIntent)
            .build()

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (_: Exception) {
            stopSelf()
            return START_NOT_STICKY
        }

        handler.removeCallbacks(autoStopRunnable)
        handler.postDelayed(autoStopRunnable, MAX_KEEP_ALIVE_MS)
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int) {
        stopSelf()
    }

    override fun onDestroy() {
        handler.removeCallbacks(autoStopRunnable)
        super.onDestroy()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(NotificationManager::class.java) ?: return
            if (manager.getNotificationChannel(CHANNEL_ID) == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "登录配对保活",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "输入 WhatsApp 8 位配对码期间保持网页连接不中断"
                }
                manager.createNotificationChannel(channel)
            }
        }
    }

    companion object {
        private const val CHANNEL_ID = "wtx_pairing_keep_alive"
        private const val NOTIFICATION_ID = 1001
        private const val MAX_KEEP_ALIVE_MS = 150_000L

        fun start(context: Context) {
            try {
                val intent = Intent(context.applicationContext, PairingKeepAliveService::class.java)
                ContextCompat.startForegroundService(context.applicationContext, intent)
            } catch (_: Exception) {
                // Ignore if OEM blocks background foreground-service launch.
            }
        }

        fun stop(context: Context) {
            try {
                val intent = Intent(context.applicationContext, PairingKeepAliveService::class.java)
                context.applicationContext.stopService(intent)
            } catch (_: Exception) {
            }
        }
    }
}
