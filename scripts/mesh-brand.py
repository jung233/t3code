#!/usr/bin/env python3
"""Apply Meshdesk branding to a checked-out source tree before packaging."""

from __future__ import annotations

import re
from pathlib import Path

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
BRAND_NAME = "Meshdesk"
ANDROID_APP_ID = "io.github.jung233.meshdesk"
WINDOWS_APP_ID = "io.github.jung233.meshdesk"
TEAL = (12, 143, 132, 255)
LIGHT_BACKGROUND = (244, 251, 249, 255)
SQUARE_MARK_PATH = (
    "M 174 798 L 174 226 L 357 226 L 512 410 L 667 226 L 850 226 "
    "L 850 798 L 669 798 L 669 501 L 512 682 L 355 501 L 355 798 Z"
)
WIDE_MARK_PATH = (
    "M 160 830 L 160 194 L 420 194 L 768 522 L 1116 194 L 1376 194 "
    "L 1376 830 L 1112 830 L 1112 480 L 768 802 L 424 480 L 424 830 Z"
)
TEXT_SUFFIXES = {".cjs", ".css", ".html", ".js", ".json", ".md", ".mjs", ".svg", ".ts", ".tsx", ".xml"}


def read_utf8(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def replace_anchor(relative_path: str, old: str, new: str, count: int = 1) -> None:
    path = ROOT / relative_path
    source = read_utf8(path)
    occurrences = source.count(old)
    if occurrences == 0 and (not new or new in source):
        return
    if occurrences != count:
        raise RuntimeError(f"Expected {count} branding anchor(s) in {relative_path}; found {occurrences}.")
    path.write_bytes(source.replace(old, new, count).encode("utf-8"))


def replace_all(relative_path: str, replacements: tuple[tuple[str, str], ...]) -> None:
    path = ROOT / relative_path
    source = read_utf8(path)
    updated = source
    for old, new in replacements:
        updated = updated.replace(old, new)
    if updated != source:
        path.write_bytes(updated.encode("utf-8"))


def draw_mark(size: int, color: tuple[int, int, int, int], wide: bool = False) -> Image.Image:
    scale = 4
    image = Image.new("RGBA", (size * scale, size * scale), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    coordinates = (
        [
            (160, 830), (160, 194), (420, 194), (768, 522), (1116, 194),
            (1376, 194), (1376, 830), (1112, 830), (1112, 480), (768, 802),
            (424, 480), (424, 830),
        ]
        if wide
        else [
            (174, 798), (174, 226), (357, 226), (512, 410), (667, 226),
            (850, 226), (850, 798), (669, 798), (669, 501), (512, 682),
            (355, 501), (355, 798),
        ]
    )
    source_width, source_height = (1536, 1024) if wide else (1024, 1024)
    points = [(x * size * scale / source_width, y * size * scale / source_height) for x, y in coordinates]
    draw.polygon(points, fill=color)
    return image.resize((size, size), Image.Resampling.LANCZOS)


def generate_icons() -> None:
    app_icon = Image.new("RGBA", (1024, 1024), LIGHT_BACKGROUND)
    mark = draw_mark(1024, TEAL)
    app_icon.alpha_composite(mark)

    output = ROOT / "assets" / "prod"
    output.mkdir(parents=True, exist_ok=True)
    app_icon.save(output / "meshdesk-icon-1024.png", format="PNG")
    app_icon.save(
        output / "meshdesk-windows.ico",
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    mobile_assets = ROOT / "apps" / "mobile" / "assets"
    draw_mark(1024, TEAL).save(mobile_assets / "android-icon-foreground.png", format="PNG")
    draw_mark(1024, (255, 255, 255, 255)).save(mobile_assets / "android-icon-mark.png", format="PNG")
    draw_mark(96, (255, 255, 255, 255)).save(mobile_assets / "android-notification-icon.png", format="PNG")

    for relative_path in (
        "apps/mobile/assets/welcome-motion/mark.png",
        "apps/mobile/assets/welcome-motion/light/mark.png",
    ):
        asset = ROOT / relative_path
        with Image.open(asset) as source:
            size = source.size
        draw_mark(size[0], TEAL).save(asset, format="PNG")


def replace_wordmark(relative_path: str, mobile: bool = False) -> None:
    path = ROOT / relative_path
    source = read_utf8(path)
    new_view_box = 'viewBox="0 0 1024 1024"'
    updated = re.sub(r'viewBox="[^"]+"', new_view_box, source, count=1)

    if mobile:
        updated, path_count = re.subn(
            r'(<ThemedPath\s+d=")[^"]+(")',
            lambda match: match.group(1) + SQUARE_MARK_PATH + match.group(2),
            updated,
            count=1,
        )
        updated = updated.replace("const aspectRatio = 94.3941 / 56.96;", "const aspectRatio = 1;")
        updated = updated.replace('accessibilityLabel="T3"', 'accessibilityLabel="Meshdesk"')
    else:
        updated, path_count = re.subn(
            r'(<path\s+d=")[^"]+(")',
            lambda match: match.group(1) + SQUARE_MARK_PATH + match.group(2),
            updated,
            count=1,
        )

    already_branded = SQUARE_MARK_PATH in source and new_view_box in source
    if path_count != 1 and not already_branded:
        raise RuntimeError(f"Expected one wordmark path in {relative_path}; found {path_count}.")
    if updated != source:
        path.write_bytes(updated.encode("utf-8"))


def brand_source_copy() -> None:
    roots = (
        ROOT / "apps" / "desktop" / "src",
        ROOT / "apps" / "mobile" / "src",
        ROOT / "apps" / "web" / "src",
    )
    replacements = (
        ("T3 Code Mobile", BRAND_NAME),
        ("T3 Code", BRAND_NAME),
        ("Open T3 to refresh", f"Open {BRAND_NAME} to refresh"),
        ("Open T3 to connect", f"Open {BRAND_NAME} to connect"),
        ("Open T3", f"Open {BRAND_NAME}"),
        ("Tap to connect in T3", f"Tap to connect in {BRAND_NAME}"),
        ("more in T3", f"more in {BRAND_NAME}"),
        ('app: "T3"', f'app: "{BRAND_NAME}"'),
        ("app: 'T3'", f"app: '{BRAND_NAME}'"),
        ('title: "T3"', f'title: "{BRAND_NAME}"'),
        ("title: 'T3'", f"title: '{BRAND_NAME}'"),
        ('"T3"', f'"{BRAND_NAME}"'),
        ("'T3'", f"'{BRAND_NAME}'"),
    )
    for source_root in roots:
        for path in source_root.rglob("*"):
            if not path.is_file() or path.suffix not in TEXT_SUFFIXES:
                continue
            source = read_utf8(path)
            updated = source
            if path.name == "SettingsVoiceRouteScreen.tsx":
                updated = updated.replace(
                    'projectIcon: { kind: "monogram", text: "T3", color: "blue" }',
                    'projectIcon: { kind: "monogram", text: "M", color: "blue" }',
                )
            for old, new in replacements:
                updated = updated.replace(old, new)
            if updated != source:
                path.write_bytes(updated.encode("utf-8"))


def apply_source_changes() -> None:
    replace_anchor(
        "apps/desktop/package.json",
        '"productName": "T3 Code (Beta)"',
        '"productName": "Meshdesk"',
    )
    replace_anchor(
        "scripts/lib/brand-assets.ts",
        'productionWindowsIconIco: "assets/prod/t3-black-windows.ico",',
        'productionWindowsIconIco: "assets/prod/meshdesk-windows.ico",',
    )
    replace_anchor(
        "scripts/lib/brand-assets.ts",
        'nightlyWindowsIconIco: "assets/nightly/nightly-windows.ico",',
        'nightlyWindowsIconIco: "assets/prod/meshdesk-windows.ico",',
    )
    replace_anchor(
        "scripts/build-desktop-artifact.ts",
        'artifactName: "T3-Code-${version}-${arch}.${ext}",',
        'artifactName: "Meshdesk-${version}-${arch}.${ext}",',
    )
    replace_anchor(
        "scripts/build-desktop-artifact.ts",
        'appId: DESKTOP_APP_ID,',
        f'appId: platform === "win" ? "{WINDOWS_APP_ID}" : DESKTOP_APP_ID,',
    )
    replace_anchor(
        "scripts/build-desktop-artifact.ts",
        '  return resolveDesktopUpdateChannel(version) === "nightly"\n'
        '    ? "T3 Code (Nightly)"\n'
        '    : (desktopPackageJson.productName ?? "T3 Code");',
        '  return resolveDesktopUpdateChannel(version) === "nightly"\n'
        '    ? "Meshdesk (Nightly)"\n'
        '    : (desktopPackageJson.productName ?? "Meshdesk");',
    )
    replace_anchor(
        "scripts/build-desktop-artifact.ts",
        '  if (!owner || !repo || rest.length > 0) return undefined;\n',
        '  if (!owner || !repo || rest.length > 0) return undefined;\n'
        '  if (owner.toLowerCase() === "pingdotgg" && repo.toLowerCase() === "t3code") {\n'
        '    return undefined;\n'
        '  }\n',
    )
    replace_anchor(
        "apps/desktop/src/app/DesktopEnvironment.ts",
        'isDevelopment ? "com.t3tools.t3code.dev" : "com.t3tools.t3code",',
        f'isDevelopment ? "com.t3tools.t3code.dev" : "{WINDOWS_APP_ID}",',
    )
    replace_anchor(
        "apps/desktop/src/app/DesktopAssets.ts",
        'ico: "t3-black-windows.ico",',
        'ico: "meshdesk-windows.ico",',
    )
    replace_anchor(
        "apps/desktop/resources/installer.nsh",
        "'T3 Code (Alpha)', 'T3 Code (Beta)', 'T3 Code (Nightly)'",
        "'Meshdesk', 'Meshdesk Beta', 'Meshdesk (Nightly)'",
    )
    replace_anchor(
        "apps/desktop/resources/installer.nsh",
        '      ${If} $1 == "T3 Code (Alpha)"\n'
        '      ${OrIf} $1 == "T3 Code (Beta)"\n'
        '      ${OrIf} $1 == "T3 Code (Nightly)"',
        '      ${If} $1 == "Meshdesk"\n'
        '      ${OrIf} $1 == "Meshdesk Beta"\n'
        '      ${OrIf} $1 == "Meshdesk (Nightly)"',
    )

    replace_anchor(
        "apps/mobile/app.config.ts",
        'appIcon: fromRepoRoot(BRAND_ASSET_PATHS.productionIosIconPng),',
        'appIcon: fromRepoRoot("assets/prod/meshdesk-icon-1024.png"),',
    )
    replace_anchor(
        "apps/mobile/app.config.ts",
        'appName: "T3 Code Dev",',
        'appName: "Meshdesk Dev",',
    )
    replace_anchor(
        "apps/mobile/app.config.ts",
        'appName: "T3 Code Preview",',
        'appName: "Meshdesk Preview",',
    )
    replace_anchor(
        "apps/mobile/app.config.ts",
        'appName: "T3 Code",',
        'appName: "Meshdesk",',
    )
    replace_anchor(
        "apps/mobile/app.config.ts",
        'androidPackage: "com.t3tools.t3code",',
        f'androidPackage: "{ANDROID_APP_ID}",',
    )
    replace_anchor(
        "apps/mobile/app.config.ts",
        'androidAdaptiveBackgroundColor: "#000000",',
        'androidAdaptiveBackgroundColor: "#F4FBF9",',
    )
    replace_anchor(
        "apps/mobile/app.config.ts",
        'androidNotificationColor: "#FFFFFF",',
        'androidNotificationColor: "#0C8F84",',
    )
    replace_anchor(
        "apps/mobile/app.config.ts",
        'enabled: repoEnv.T3CODE_MOBILE_UPDATES_ENABLED !== "0",',
        'enabled: false,',
    )
    replace_anchor(
        "apps/mobile/app.config.ts",
        '    url: "https://u.expo.dev/d763fcb8-d37c-41ea-a773-b54a0ab4a454",\n',
        "",
    )
    replace_all("apps/mobile/app.config.ts", (("T3 Code", BRAND_NAME),))

    replace_wordmark("apps/web/src/components/T3Wordmark.tsx")
    replace_wordmark("apps/mobile/src/components/T3Wordmark.tsx", mobile=True)
    replace_anchor(
        "apps/mobile/src/components/CompactBrandTitle.tsx",
        'const WORDMARK_SUFFIX = "Code";',
        'const WORDMARK_SUFFIX = "Meshdesk";',
    )
    replace_anchor(
        "apps/web/src/components/sidebar/SidebarChrome.tsx",
        '<T3Wordmark aria-label="T3"',
        '<T3Wordmark aria-label="Meshdesk"',
    )
    replace_anchor(
        "apps/web/src/components/sidebar/SidebarChrome.tsx",
        '{"Code"}',
        '{"Meshdesk"}',
    )
    replace_anchor(
        "apps/web/src/components/ui/standalone-page.tsx",
        '<span className="text-lg font-medium tracking-tight">Code</span>',
        '<span className="text-lg font-medium tracking-tight">Meshdesk</span>',
    )


def replace_widget_mark() -> None:
    path = ROOT / "apps" / "mobile" / "assets" / "widget" / "T3Mark.svg"
    svg = (
        '<svg width="111" height="74" viewBox="0 0 1536 1024" fill="none" '
        'xmlns="http://www.w3.org/2000/svg">\n'
        f'<path d="{WIDE_MARK_PATH}" fill="#0C8F84"/>\n'
        '</svg>\n'
    )
    if read_utf8(path) != svg:
        path.write_bytes(svg.encode("utf-8"))


def main() -> None:
    generate_icons()
    apply_source_changes()
    brand_source_copy()
    replace_widget_mark()
    print(f"Applied {BRAND_NAME} branding to desktop and Android source assets.")


if __name__ == "__main__":
    main()
