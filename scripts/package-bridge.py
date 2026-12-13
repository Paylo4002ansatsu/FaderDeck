#!/usr/bin/env python3
"""Build the standalone FaderDeck bridge archive used by the local panel."""

from pathlib import Path
import os
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CLIENT_DIR = ROOT / "client"
OUTPUT = Path(os.environ.get("FADER_BRIDGE_OUTPUT", CLIENT_DIR / "downloads" / "fader-bridge.zip")).resolve()
REQUIRED_FILES = (
    ROOT / "server.cjs",
    ROOT / "server-utils.cjs",
    ROOT / "bridge" / "midi-manager.cjs",
    ROOT / "bridge" / "auth.cjs",
    ROOT / "bridge" / "rate-limiter.cjs",
    ROOT / "bridge" / "websocket-handler.cjs",
    ROOT / "bridge" / "layout-persistence.cjs",
    ROOT / "bridge" / "websocket-gateway.cjs",
    ROOT / "bridge" / "http-router.cjs",
    ROOT / "bridge" / "token-store.cjs",
    ROOT / "bridge" / "paired-devices.cjs",
    ROOT / "bridge" / "network-addresses.cjs",
    ROOT / "bridge" / "supabase-client.cjs",
    ROOT / "bridge" / "secure-storage.cjs",
    ROOT / "bridge" / "session-vault.cjs",
    ROOT / "bridge" / "entitlement-service.cjs",
    ROOT / "bridge" / "entitlement-signature.cjs",
    ROOT / "bridge" / "machine-id.cjs",
    ROOT / "bridge" / "update-checker.cjs",
    ROOT / "bridge" / "control-state.cjs",
    ROOT / "fader-bridge" / "package.json",
    ROOT / "fader-bridge" / "package-lock.json",
    ROOT / "README.md",
    CLIENT_DIR / "index.html",
    CLIENT_DIR / "pwa-bootstrap.js",
    CLIENT_DIR / "pwa-crypto.js",
    CLIENT_DIR / "guia-midi-windows.html",
    CLIENT_DIR / "guia-midi-windows.css",
    CLIENT_DIR / "guia-assets" / "loopmidi-window.png",
    CLIENT_DIR / "guia-assets" / "guia-windows-loopmidi-porta.jpeg",
    CLIENT_DIR / "guia-assets" / "guia-windows-bandeja.jpeg",
    CLIENT_DIR / "guia-assets" / "guia-windows-autostart.jpeg",
    CLIENT_DIR / "guia-assets" / "churchdaw.jpeg",
    CLIENT_DIR / "guia-assets" / "kontakt_passo1.png",
    CLIENT_DIR / "guia-assets" / "kontakt_passo2.jpeg",
    CLIENT_DIR / "guia-assets" / "ableton-midi-ports.png",
    CLIENT_DIR / "guia-assets" / "fl-studio-midi-input.png",
)


def add_file(archive: zipfile.ZipFile, source: Path, archive_name: str) -> None:
    if not source.is_file():
        raise FileNotFoundError(f"Arquivo necessário ao pacote não encontrado: {source}")
    archive.write(source, archive_name)


def build_archive() -> None:
    missing = [str(path.relative_to(ROOT)) for path in REQUIRED_FILES if not path.is_file()]
    if missing:
        raise FileNotFoundError("Arquivos necessários ausentes: " + ", ".join(missing))

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary_name = tempfile.mkstemp(prefix="fader-bridge-", suffix=".zip", dir=OUTPUT.parent)
    os.close(handle)
    temporary_path = Path(temporary_name)

    try:
        with zipfile.ZipFile(temporary_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            add_file(archive, ROOT / "server.cjs", "server.cjs")
            add_file(archive, ROOT / "server-utils.cjs", "server-utils.cjs")
            for module_name in (
                "midi-manager.cjs", "auth.cjs", "rate-limiter.cjs", "websocket-handler.cjs", "layout-persistence.cjs",
                "websocket-gateway.cjs", "http-router.cjs", "token-store.cjs", "paired-devices.cjs", "network-addresses.cjs",
                "supabase-client.cjs", "entitlement-service.cjs", "entitlement-signature.cjs",
                "secure-storage.cjs", "session-vault.cjs",
                "machine-id.cjs", "update-checker.cjs",
                "control-state.cjs",
            ):
                add_file(archive, ROOT / "bridge" / module_name, Path("bridge") / module_name)
            runtime_config = ROOT / "bridge" / "runtime-config.generated.cjs"
            if runtime_config.is_file():
                add_file(archive, runtime_config, Path("bridge") / runtime_config.name)
            add_file(archive, ROOT / "fader-bridge" / "package.json", "package.json")
            add_file(archive, ROOT / "fader-bridge" / "package-lock.json", "package-lock.json")
            add_file(archive, ROOT / "README.md", "README.md")

            for source in sorted(CLIENT_DIR.rglob("*")):
                if not source.is_file():
                    continue
                relative = source.relative_to(CLIENT_DIR)
                if relative.parts[0] == "downloads":
                    continue
                if source.name == ".DS_Store":
                    continue
                archive.write(source, Path("client") / relative)

        with zipfile.ZipFile(temporary_path, "r") as archive:
            corrupt_entry = archive.testzip()
            if corrupt_entry:
                raise zipfile.BadZipFile(f"Entrada corrompida no pacote: {corrupt_entry}")
            names = set(archive.namelist())
            required_entries = {
                "client/index.html", "client/admin/index.html", "client/admin/bridge.css", "client/admin/bridge.js",
                "client/bridge-bootstrap.js", "client/pwa-bootstrap.js", "client/pwa-crypto.js",
                "client/guia-midi-windows.html", "client/guia-midi-windows.css",
                "client/guia-assets/loopmidi-window.png",
                "client/guia-assets/guia-windows-loopmidi-porta.jpeg",
                "client/guia-assets/guia-windows-bandeja.jpeg",
                "client/guia-assets/guia-windows-autostart.jpeg",
                "client/guia-assets/churchdaw.jpeg", "client/guia-assets/kontakt_passo1.png",
                "client/guia-assets/kontakt_passo2.jpeg",
                "client/guia-assets/ableton-midi-ports.png", "client/guia-assets/fl-studio-midi-input.png",
                "server.cjs", "server-utils.cjs", "bridge/midi-manager.cjs", "bridge/auth.cjs", "bridge/rate-limiter.cjs",
                "bridge/websocket-handler.cjs", "bridge/layout-persistence.cjs", "bridge/websocket-gateway.cjs",
                "bridge/http-router.cjs", "bridge/token-store.cjs", "bridge/paired-devices.cjs", "bridge/network-addresses.cjs",
                "bridge/supabase-client.cjs", "bridge/entitlement-service.cjs", "bridge/entitlement-signature.cjs", "bridge/machine-id.cjs",
                "bridge/secure-storage.cjs", "bridge/session-vault.cjs",
                "bridge/update-checker.cjs", "client/update-modal.js", "client/update-modal.css",
                "bridge/control-state.cjs", "client/connection-indicator.js", "client/connection-indicator.css",
                "package.json", "package-lock.json", "README.md",
            }
            missing_entries = sorted(required_entries - names)
            if missing_entries:
                raise zipfile.BadZipFile("Entradas ausentes no pacote: " + ", ".join(missing_entries))

        os.replace(temporary_path, OUTPUT)
        os.chmod(OUTPUT, 0o644)
    finally:
        temporary_path.unlink(missing_ok=True)

    with zipfile.ZipFile(OUTPUT, "r") as archive:
        entry_count = len(archive.namelist())
    print(f"Pacote criado: {OUTPUT}")
    print(f"Entradas: {entry_count}")


if __name__ == "__main__":
    build_archive()
