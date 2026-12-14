"""Install the shared Poliglota icon into Capacitor's generated Android project."""

from pathlib import Path
from xml.etree import ElementTree as ET

ANDROID = "http://schemas.android.com/apk/res/android"
SVG = "{http://www.w3.org/2000/svg}"
A = f"{{{ANDROID}}}"
ET.register_namespace("android", ANDROID)

ROOT = Path(__file__).resolve().parents[1]
MAIN = ROOT / "android/app/src/main"
RES = MAIN / "res"
ART = ET.parse(ROOT / "public/poliglota-icon.svg").getroot()
TILE = ART.find(f"{SVG}path[@id='tile']")
MARK = ART.find(f"{SVG}g[@id='translation-mark']")

if TILE is None or MARK is None or not len(MARK):
    raise ValueError("Missing paths in poliglota-icon.svg")


def write_xml(path: Path, root: ET.Element) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ET.indent(root, space="    ")
    ET.ElementTree(root).write(path, encoding="utf-8", xml_declaration=True)


def add_path(parent: ET.Element, d: str, fill: str) -> None:
    ET.SubElement(parent, "path", {A + "pathData": d, A + "fillColor": fill})


def vector(size: int) -> ET.Element:
    return ET.Element("vector", {
        A + "width": f"{size}dp", A + "height": f"{size}dp",
        A + "viewportWidth": "108", A + "viewportHeight": "108",
    })


def legacy(is_round: bool) -> ET.Element:
    root = vector(48)
    circle = "M54 0A54 54 0 1 1 54 108A54 54 0 1 1 54 0Z"
    add_path(root, circle if is_round else TILE.attrib["d"], TILE.attrib["fill"])
    for path in MARK:
        add_path(root, path.attrib["d"], path.attrib["fill"])
    return root


foreground = vector(108)
# Keep the artwork inside the centered 66dp safe area of the adaptive canvas.
safe = ET.SubElement(foreground, "group", {
    A + "pivotX": "54", A + "pivotY": "54", A + "scaleX": "0.80", A + "scaleY": "0.80",
})
for path in MARK:
    add_path(safe, path.attrib["d"], path.attrib["fill"])
write_xml(RES / "drawable/poliglota_foreground.xml", foreground)

colors = ET.Element("resources")
ET.SubElement(colors, "color", {"name": "poliglota_icon_background"}).text = TILE.attrib["fill"]
write_xml(RES / "values/poliglota_icon_colors.xml", colors)

adaptive = ET.Element("adaptive-icon")
ET.SubElement(adaptive, "background", {A + "drawable": "@color/poliglota_icon_background"})
ET.SubElement(adaptive, "foreground", {A + "drawable": "@drawable/poliglota_foreground"})

for is_round in (False, True):
    name = "poliglota_launcher_round" if is_round else "poliglota_launcher"
    write_xml(RES / "mipmap-anydpi" / f"{name}.xml", legacy(is_round))
    write_xml(RES / "mipmap-anydpi-v26" / f"{name}.xml", adaptive)

manifest_path = MAIN / "AndroidManifest.xml"
manifest = ET.parse(manifest_path)
application = manifest.find("application")
if application is None:
    raise ValueError("Missing <application> in Capacitor Android manifest")
application.set(A + "icon", "@mipmap/poliglota_launcher")
application.set(A + "roundIcon", "@mipmap/poliglota_launcher_round")
write_xml(manifest_path, manifest.getroot())
