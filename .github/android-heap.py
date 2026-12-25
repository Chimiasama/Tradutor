"""Enable android:largeHeap so PDF rendering and exports have extra memory headroom."""

from pathlib import Path
from xml.etree import ElementTree as ET

ANDROID = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID)

path = Path("android/app/src/main/AndroidManifest.xml")
manifest = ET.parse(path)
root = manifest.getroot()
application = root.find("application")
if application is None:
    raise SystemExit("Elemento <application> não encontrado em AndroidManifest.xml")

attr = f"{{{ANDROID}}}largeHeap"
if application.get(attr) != "true":
    application.set(attr, "true")
    ET.indent(manifest, space="    ")
    manifest.write(path, encoding="utf-8", xml_declaration=True)
