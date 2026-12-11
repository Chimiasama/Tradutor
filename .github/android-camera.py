"""Make the installed camera visible to Capacitor's Android file chooser."""

from pathlib import Path
from xml.etree import ElementTree as ET

ANDROID = "http://schemas.android.com/apk/res/android"
ACTION = "android.media.action.IMAGE_CAPTURE"
ET.register_namespace("android", ANDROID)

path = Path("android/app/src/main/AndroidManifest.xml")
manifest = ET.parse(path)
root = manifest.getroot()
queries = root.find("queries")
if queries is None:
    queries = ET.SubElement(root, "queries")
name = f"{{{ANDROID}}}name"
if not any(action.get(name) == ACTION for action in queries.findall("intent/action")):
    intent = ET.SubElement(queries, "intent")
    ET.SubElement(intent, "action", {name: ACTION})
    ET.indent(manifest, space="    ")
    manifest.write(path, encoding="utf-8", xml_declaration=True)
