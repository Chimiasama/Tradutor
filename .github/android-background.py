"""Inject a zero-dependency Android Foreground Service (dataSync) + Capacitor plugin
so translations and exports continue running by default in the background."""

from pathlib import Path
from xml.etree import ElementTree as ET

ANDROID_NS = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID_NS)

PACKAGE_NAME = "com.chimiasama.tradutor"
PACKAGE_DIR = Path("android/app/src/main/java") / Path(*PACKAGE_NAME.split("."))
MANIFEST_PATH = Path("android/app/src/main/AndroidManifest.xml")

PERMISSIONS = [
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
    "android.permission.WAKE_LOCK",
    "android.permission.POST_NOTIFICATIONS",
]

SERVICE_JAVA = f"""package {PACKAGE_NAME};

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

public class TranslationKeepAliveService extends Service {{
    public static final String ACTION_START = "{PACKAGE_NAME}.KEEP_ALIVE_START";
    public static final String ACTION_UPDATE = "{PACKAGE_NAME}.KEEP_ALIVE_UPDATE";
    public static final String ACTION_STOP = "{PACKAGE_NAME}.KEEP_ALIVE_STOP";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_BODY = "body";

    private static final String CHANNEL_ID = "translation_keep_alive";
    private static final int NOTIFICATION_ID = 4107;
    private static final long MAX_WAKE_LOCK_MS = 4L * 60L * 60L * 1000L;

    public static volatile boolean isRunning = false;

    private PowerManager.WakeLock wakeLock;

    @Override
    public IBinder onBind(Intent intent) {{
        return null;
    }}

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {{
        String action = intent != null ? intent.getAction() : ACTION_START;

        if (ACTION_STOP.equals(action)) {{
            stopServiceCleanly();
            return START_NOT_STICKY;
        }}

        String title = intent != null ? intent.getStringExtra(EXTRA_TITLE) : null;
        String body = intent != null ? intent.getStringExtra(EXTRA_BODY) : null;
        if (title == null || title.isEmpty()) {{
            title = "Traduzindo em segundo plano";
        }}
        if (body == null || body.isEmpty()) {{
            body = "A tradução continua ativa mesmo com o app minimizado.";
        }}

        ensureChannel();
        Notification notification = buildNotification(title, body);
        startForegroundSafely(notification);
        acquireWakeLock();
        isRunning = true;

        return START_NOT_STICKY;
    }}

    @Override
    public void onTimeout(int startId, int fgsType) {{
        stopServiceCleanly();
    }}

    @Override
    public void onDestroy() {{
        releaseWakeLock();
        isRunning = false;
        super.onDestroy();
    }}

    private void ensureChannel() {{
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {{
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {{
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Tradução em segundo plano",
                    NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("Mantém a tradução e exportação ativas em segundo plano.");
                channel.setShowBadge(false);
                channel.enableVibration(false);
                channel.setSound(null, null);
                manager.createNotificationChannel(channel);
            }}
        }}
    }}

    private Notification buildNotification(String title, String body) {{
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        int iconRes = getApplicationInfo().icon;
        if (iconRes == 0) {{
            iconRes = android.R.drawable.stat_notify_sync;
        }}

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(body)
            .setSmallIcon(iconRes)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .build();
    }}

    private void startForegroundSafely(Notification notification) {{
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {{
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            );
        }} else {{
            startForeground(NOTIFICATION_ID, notification);
        }}
    }}

    private void acquireWakeLock() {{
        try {{
            if (wakeLock == null) {{
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {{
                    wakeLock = pm.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK,
                        "{PACKAGE_NAME}:TranslationKeepAlive"
                    );
                    wakeLock.setReferenceCounted(false);
                }}
            }}
            if (wakeLock != null && !wakeLock.isHeld()) {{
                wakeLock.acquire(MAX_WAKE_LOCK_MS);
            }}
        }} catch (Exception ignored) {{
            // Ignore WakeLock errors on restricted devices.
        }}
    }}

    private void releaseWakeLock() {{
        try {{
            if (wakeLock != null && wakeLock.isHeld()) {{
                wakeLock.release();
            }}
        }} catch (Exception ignored) {{
            // Ignore release errors.
        }}
    }}

    private void stopServiceCleanly() {{
        releaseWakeLock();
        isRunning = false;
        try {{
            stopForeground(STOP_FOREGROUND_REMOVE);
        }} catch (Exception ignored) {{
            // Ignore if service was not yet in foreground.
        }}
        stopSelf();
    }}
}}
"""

PLUGIN_JAVA = f"""package {PACKAGE_NAME};

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "BackgroundKeepAlive")
public class BackgroundKeepAlivePlugin extends Plugin {{
    private static final String PREFS = "poliglota_bg_prefs";
    private static final String KEY_ASKED_NOTIF = "asked_post_notifications";
    private static final int REQ_POST_NOTIF = 4108;

    private void maybeRequestNotificationPermission() {{
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (getActivity() == null) return;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) {{
            return;
        }}
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (prefs.getBoolean(KEY_ASKED_NOTIF, false)) return;
        prefs.edit().putBoolean(KEY_ASKED_NOTIF, true).apply();
        ActivityCompat.requestPermissions(
            getActivity(),
            new String[]{{ Manifest.permission.POST_NOTIFICATIONS }},
            REQ_POST_NOTIF
        );
    }}

    @PluginMethod
    public void start(PluginCall call) {{
        String title = call.getString("title", "Traduzindo em segundo plano");
        String body = call.getString("body", "Você pode sair do app enquanto o processo continua.");
        maybeRequestNotificationPermission();

        try {{
            Intent intent = new Intent(getContext(), TranslationKeepAliveService.class);
            intent.setAction(TranslationKeepAliveService.ACTION_START);
            intent.putExtra(TranslationKeepAliveService.EXTRA_TITLE, title);
            intent.putExtra(TranslationKeepAliveService.EXTRA_BODY, body);
            ContextCompat.startForegroundService(getContext(), intent);
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        }} catch (Exception ex) {{
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("error", ex.getLocalizedMessage());
            call.resolve(ret);
        }}
    }}

    @PluginMethod
    public void update(PluginCall call) {{
        if (!TranslationKeepAliveService.isRunning) {{
            call.resolve();
            return;
        }}
        String title = call.getString("title", "Traduzindo em segundo plano");
        String body = call.getString("body", "");
        try {{
            Intent intent = new Intent(getContext(), TranslationKeepAliveService.class);
            intent.setAction(TranslationKeepAliveService.ACTION_UPDATE);
            intent.putExtra(TranslationKeepAliveService.EXTRA_TITLE, title);
            intent.putExtra(TranslationKeepAliveService.EXTRA_BODY, body);
            getContext().startService(intent);
        }} catch (Exception ignored) {{
            // Best-effort notification update.
        }}
        call.resolve();
    }}

    @PluginMethod
    public void stop(PluginCall call) {{
        try {{
            Intent intent = new Intent(getContext(), TranslationKeepAliveService.class);
            getContext().stopService(intent);
        }} catch (Exception ignored) {{
            // Service may already be stopped.
        }}
        call.resolve();
    }}
}}
"""

MAIN_ACTIVITY_JAVA = f"""package {PACKAGE_NAME};

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {{
    @Override
    public void onCreate(Bundle savedInstanceState) {{
        registerPlugin(BackgroundKeepAlivePlugin.class);
        super.onCreate(savedInstanceState);
    }}

    @Override
    public void onPause() {{
        super.onPause();
        keepWebViewAliveIfRunning();
    }}

    @Override
    public void onStop() {{
        super.onStop();
        keepWebViewAliveIfRunning();
    }}

    private void keepWebViewAliveIfRunning() {{
        if (TranslationKeepAliveService.isRunning && this.bridge != null) {{
            WebView wv = this.bridge.getWebView();
            if (wv != null) {{
                wv.onResume();
                wv.resumeTimers();
            }}
        }}
    }}
}}
"""


def patch_manifest() -> None:
    manifest = ET.parse(MANIFEST_PATH)
    root = manifest.getroot()
    name_attr = f"{{{ANDROID_NS}}}name"

    existing_perms = {
        el.get(name_attr) for el in root.findall("uses-permission")
    }
    for perm in PERMISSIONS:
        if perm not in existing_perms:
            ET.SubElement(root, "uses-permission", {name_attr: perm})

    app = root.find("application")
    if app is None:
        raise SystemExit("Elemento <application> não encontrado em AndroidManifest.xml")

    service_name = ".TranslationKeepAliveService"
    existing_services = {el.get(name_attr) for el in app.findall("service")}
    if service_name not in existing_services:
        ET.SubElement(
            app,
            "service",
            {
                name_attr: service_name,
                f"{{{ANDROID_NS}}}enabled": "true",
                f"{{{ANDROID_NS}}}exported": "false",
                f"{{{ANDROID_NS}}}stopWithTask": "false",
                f"{{{ANDROID_NS}}}foregroundServiceType": "dataSync",
            },
        )

    ET.indent(manifest, space="    ")
    manifest.write(MANIFEST_PATH, encoding="utf-8", xml_declaration=True)


def write_sources() -> None:
    PACKAGE_DIR.mkdir(parents=True, exist_ok=True)
    (PACKAGE_DIR / "TranslationKeepAliveService.java").write_text(
        SERVICE_JAVA, encoding="utf-8"
    )
    (PACKAGE_DIR / "BackgroundKeepAlivePlugin.java").write_text(
        PLUGIN_JAVA, encoding="utf-8"
    )
    (PACKAGE_DIR / "MainActivity.java").write_text(
        MAIN_ACTIVITY_JAVA, encoding="utf-8"
    )


if __name__ == "__main__":
    patch_manifest()
    write_sources()
