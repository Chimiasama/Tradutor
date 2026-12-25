import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";

// Multiple of 3 bytes (~512 KB binary, ~683 KB base64) so every non-final chunk
// encodes cleanly with zero "=" padding and stays small across the Capacitor bridge.
const NATIVE_WRITE_CHUNK_BYTES = 524286;
const EXPORT_DIR = "exportacoes";

function sanitizeDownloadFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|#%&+\u0000-\u001F]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "arquivo";
}

function readBlobChunkAsBase64(chunk: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Falha ao ler trecho do arquivo."));
    reader.readAsDataURL(chunk);
  });
}

async function cleanupOldExports(keepFilename: string): Promise<void> {
  try {
    const listing = await Filesystem.readdir({
      path: EXPORT_DIR,
      directory: Directory.Cache,
    });
    for (const entry of listing.files) {
      if (entry.type === "file" && entry.name !== keepFilename) {
        await Filesystem.deleteFile({
          path: `${EXPORT_DIR}/${entry.name}`,
          directory: Directory.Cache,
        }).catch(() => {});
      }
    }
  } catch {
    // Export directory may not exist yet on first save.
  }
}

function isShareCanceledError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /cancel/i.test(msg);
}

export async function downloadFile(
  blob: Blob,
  name: string,
  onSaveProgress?: (writtenBytes: number, totalBytes: number) => void
): Promise<void> {
  const filename = sanitizeDownloadFilename(name);

  if (Capacitor.isNativePlatform()) {
    const filePath = `${EXPORT_DIR}/${filename}`;
    await cleanupOldExports(filename);

    const totalBytes = blob.size;
    let savedUri = "";

    if (totalBytes === 0) {
      const saved = await Filesystem.writeFile({
        path: filePath,
        data: "",
        directory: Directory.Cache,
        recursive: true,
      });
      savedUri = saved.uri;
    } else {
      for (let offset = 0; offset < totalBytes; offset += NATIVE_WRITE_CHUNK_BYTES) {
        const end = Math.min(totalBytes, offset + NATIVE_WRITE_CHUNK_BYTES);
        const chunkBase64 = await readBlobChunkAsBase64(blob.slice(offset, end));

        if (offset === 0) {
          const saved = await Filesystem.writeFile({
            path: filePath,
            data: chunkBase64,
            directory: Directory.Cache,
            recursive: true,
          });
          savedUri = saved.uri;
        } else {
          await Filesystem.appendFile({
            path: filePath,
            data: chunkBase64,
            directory: Directory.Cache,
          });
        }

        onSaveProgress?.(end, totalBytes);
        // Yield briefly so Android WebView can garbage-collect each chunk.
        await new Promise((resolve) => setTimeout(resolve, 4));
      }
    }

    if (!savedUri) {
      const resolved = await Filesystem.getUri({
        path: filePath,
        directory: Directory.Cache,
      });
      savedUri = resolved.uri;
    }

    try {
      await Share.share({
        title: filename,
        dialogTitle: filename,
        files: [savedUri],
      });
    } catch (err) {
      if (!isShareCanceledError(err)) {
        throw err;
      }
    }
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
