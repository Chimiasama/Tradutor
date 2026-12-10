import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";

export async function downloadFile(blob: Blob, name: string): Promise<void> {
  const filename = name.replace(/[\\/:*?"<>|\u0000-\u001F]/g, "_");

  if (Capacitor.isNativePlatform()) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const saved = await Filesystem.writeFile({
      path: `exportacoes/${filename}`,
      data: dataUrl.slice(dataUrl.indexOf(",") + 1),
      directory: Directory.Cache,
      recursive: true,
    });
    await Share.share({ title: filename, files: [saved.uri] });
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
