from pathlib import Path
import shutil
import sys


def replace_once(source: str, marker: str, replacement: str, description: str) -> str:
    count = source.count(marker)
    if count != 1:
        raise SystemExit(f"Expected one {description} insertion point, found {count}.")
    return source.replace(marker, replacement, 1)


repo_root = Path(__file__).resolve().parents[1]
if len(sys.argv) != 2:
    raise SystemExit("Usage: python scripts/mesh-windows-prepare.py <mesh-host.exe>")

mesh_host_source = Path(sys.argv[1]).resolve()
if not mesh_host_source.is_file():
    raise SystemExit(f"Missing core artifact: {mesh_host_source}")

mesh_host_destination = repo_root / "apps" / "desktop" / "resources" / "mesh-host.exe"
mesh_host_destination.parent.mkdir(parents=True, exist_ok=True)
shutil.copy2(mesh_host_source, mesh_host_destination)

build_script = repo_root / "scripts" / "build-desktop-artifact.ts"
contents = build_script.read_bytes().decode("utf-8")
newline = "\r\n" if "\r\n" in contents else "\n"

def with_newlines(value: str) -> str:
    return value.replace("\n", newline)


contents = replace_once(
    contents,
    with_newlines('      ...(platform === "win" ? WINDOWS_SERVER_EXTRA_RESOURCES : []),\n'),
    with_newlines(
        '      ...(platform === "win" ? WINDOWS_SERVER_EXTRA_RESOURCES : []),\n'
        '      ...(platform === "win"\n'
        '        ? [{ from: "apps/desktop/prod-resources/mesh-host.exe", to: "mesh-host.exe" }]\n'
        '        : []),\n'
    ),
    "Windows extraResources",
)
contents = replace_once(
    contents,
    with_newlines('  "resource-monitor-missing",\n'),
    with_newlines('  "resource-monitor-missing",\n  "mesh-host-missing",\n'),
    "Windows payload validation reason",
)
contents = replace_once(
    contents,
    with_newlines(
        '    if (this.reason === "resource-monitor-missing") {\n'
        '      return "Windows packaged payload is missing the resource monitor executable.";\n'
        '    }\n'
    ),
    with_newlines(
        '    if (this.reason === "resource-monitor-missing") {\n'
        '      return "Windows packaged payload is missing the resource monitor executable.";\n'
        '    }\n'
        '    if (this.reason === "mesh-host-missing") {\n'
        '      return "Windows packaged payload is missing resources/mesh-host.exe.";\n'
        '    }\n'
    ),
    "Windows payload validation message",
)
contents = replace_once(
    contents,
    with_newlines(
        '  const resourceMonitorPath = path.join(\n'
        '    resourcesDir,\n'
        '    "resource-monitor",\n'
    ),
    with_newlines(
        '  const meshHostPath = path.join(resourcesDir, "mesh-host.exe");\n'
        '  if (!(yield* isFile(meshHostPath))) {\n'
        '    return yield* new WindowsPackagedPayloadValidationError({\n'
        '      reason: "mesh-host-missing",\n'
        '      packagedAppDir,\n'
        '      missingFiles: ["mesh-host.exe"],\n'
        '    });\n'
        '  }\n'
        '  const resourceMonitorPath = path.join(\n'
        '    resourcesDir,\n'
        '    "resource-monitor",\n'
    ),
    "Windows packaged resource validation",
)
build_script.write_bytes(contents.encode("utf-8"))
print(f"Staged {mesh_host_destination}")
