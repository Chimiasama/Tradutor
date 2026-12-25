"""Inject a zero-dependency Android Capacitor plugin that streams exported files
directly into the public Downloads folder via MediaStore (Android 10+)."""

from pathlib import Path

PACKAGE_NAME = "com.chimiasama.tradutor"
PACKAGE_DIR = Path("android/app/src/main/java") / Path(*PACKAGE_NAME.split("."))

PLUGIN_JAVA = f"""package {PACKAGE_NAME};

import android.content.ContentResolver;
import android.content.ContentValues;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

@CapacitorPlugin(name = "PublicDownloads")
public class PublicDownloadsPlugin extends Plugin {{
    private static final int COPY_BUFFER_BYTES = 64 * 1024;

    @PluginMethod
    public void saveToDownloads(PluginCall call) {{
        String sourceUriStr = call.getString("sourceUri");
        String filename = call.getString("filename");
        String mimeType = call.getString("mimeType", "application/octet-stream");

        if (sourceUriStr == null || sourceUriStr.isEmpty() || filename == null || filename.isEmpty()) {{
            JSObject ret = new JSObject();
            ret.put("saved", false);
            ret.put("error", "Parâmetros inválidos para salvar em Downloads.");
            call.resolve(ret);
            return;
        }}

        Uri parsed = Uri.parse(sourceUriStr);
        String sourcePath = parsed.getPath();
        if (sourcePath == null || sourcePath.isEmpty()) {{
            JSObject ret = new JSObject();
            ret.put("saved", false);
            ret.put("error", "Caminho de origem inválido.");
            call.resolve(ret);
            return;
        }}

        File sourceFile = new File(sourcePath);
        if (!sourceFile.exists() || !sourceFile.isFile()) {{
            JSObject ret = new JSObject();
            ret.put("saved", false);
            ret.put("error", "Arquivo temporário não encontrado.");
            call.resolve(ret);
            return;
        }}

        final String safeName = filename;
        final String safeMime = (mimeType == null || mimeType.isEmpty())
            ? "application/octet-stream"
            : mimeType;

        new Thread(() -> {{
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {{
                saveViaMediaStore(call, sourceFile, safeName, safeMime);
            }} else {{
                saveLegacy(call, sourceFile, safeName, safeMime);
            }}
        }}).start();
    }}

    private void saveViaMediaStore(PluginCall call, File sourceFile, String filename, String mimeType) {{
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
        values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        values.put(MediaStore.Downloads.IS_PENDING, 1);

        Uri targetUri = null;
        try {{
            targetUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (targetUri == null) {{
                JSObject ret = new JSObject();
                ret.put("saved", false);
                ret.put("error", "Não foi possível criar o arquivo em Downloads.");
                call.resolve(ret);
                return;
            }}

            try (InputStream in = new FileInputStream(sourceFile);
                 OutputStream out = resolver.openOutputStream(targetUri, "w")) {{
                if (out == null) {{
                    throw new IllegalStateException("Fluxo de saída indisponível.");
                }}
                byte[] buffer = new byte[COPY_BUFFER_BYTES];
                int read;
                while ((read = in.read(buffer)) != -1) {{
                    out.write(buffer, 0, read);
                }}
                out.flush();
            }}

            ContentValues finish = new ContentValues();
            finish.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(targetUri, finish, null, null);

            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("uri", targetUri.toString());
            ret.put("location", "Downloads/" + filename);
            call.resolve(ret);
        }} catch (Exception ex) {{
            if (targetUri != null) {{
                try {{
                    resolver.delete(targetUri, null, null);
                }} catch (Exception ignored) {{
                    // Ignore cleanup errors.
                }}
            }}
            JSObject ret = new JSObject();
            ret.put("saved", false);
            ret.put("error", ex.getLocalizedMessage());
            call.resolve(ret);
        }}
    }}

    @SuppressWarnings("deprecation")
    private void saveLegacy(PluginCall call, File sourceFile, String filename, String mimeType) {{
        try {{
            File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (downloadsDir == null || (!downloadsDir.exists() && !downloadsDir.mkdirs())) {{
                JSObject ret = new JSObject();
                ret.put("saved", false);
                ret.put("error", "Pasta Downloads inacessível.");
                call.resolve(ret);
                return;
            }}

            File destFile = uniqueLegacyFile(downloadsDir, filename);
            try (InputStream in = new FileInputStream(sourceFile);
                 OutputStream out = new FileOutputStream(destFile)) {{
                byte[] buffer = new byte[COPY_BUFFER_BYTES];
                int read;
                while ((read = in.read(buffer)) != -1) {{
                    out.write(buffer, 0, read);
                }}
                out.flush();
            }}

            MediaScannerConnection.scanFile(
                getContext(),
                new String[]{{ destFile.getAbsolutePath() }},
                new String[]{{ mimeType }},
                null
            );

            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("uri", Uri.fromFile(destFile).toString());
            ret.put("location", "Downloads/" + destFile.getName());
            call.resolve(ret);
        }} catch (Exception ex) {{
            JSObject ret = new JSObject();
            ret.put("saved", false);
            ret.put("error", ex.getLocalizedMessage());
            call.resolve(ret);
        }}
    }}

    private File uniqueLegacyFile(File dir, String filename) {{
        File candidate = new File(dir, filename);
        if (!candidate.exists()) return candidate;

        int dot = filename.lastIndexOf('.');
        String base = dot > 0 ? filename.substring(0, dot) : filename;
        String ext = dot > 0 ? filename.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {{
            File next = new File(dir, base + " (" + i + ")" + ext);
            if (!next.exists()) return next;
        }}
        return candidate;
    }}
}}
"""


def write_plugin() -> None:
    PACKAGE_DIR.mkdir(parents=True, exist_ok=True)
    (PACKAGE_DIR / "PublicDownloadsPlugin.java").write_text(
        PLUGIN_JAVA, encoding="utf-8"
    )


def register_in_main_activity() -> None:
    main_path = PACKAGE_DIR / "MainActivity.java"
    if not main_path.exists():
        raise SystemExit(f"MainActivity.java não encontrado em {main_path}")
    content = main_path.read_text(encoding="utf-8")
    needle = "registerPlugin(PublicDownloadsPlugin.class);"
    if needle in content:
        return

    anchor = "super.onCreate(savedInstanceState);"
    if anchor not in content:
        raise SystemExit("Âncora super.onCreate(savedInstanceState) não encontrada em MainActivity.java")

    updated = content.replace(anchor, f"{needle}\n        {anchor}", 1)
    main_path.write_text(updated, encoding="utf-8")


if __name__ == "__main__":
    write_plugin()
    register_in_main_activity()
