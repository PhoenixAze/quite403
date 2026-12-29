#!/usr/bin/env python3
"""
Quite — Native desktop window launcher for Linux.
Does not start any localhost server or open any local port.
Loads dist/ files directly from memory via the custom `quite://app/` URI scheme
and connects directly to Supabase over HTTPS/WebSocket.
"""

from __future__ import annotations

import mimetypes
import os
from pathlib import Path
import sys
from urllib.parse import unquote, urlsplit
import webbrowser

# On Fedora / Wayland / VM environments (VirtualBox, VMware, Mesa), the WebKit2GTK 4.1
# DMABuf renderer can cause blank/black screens or crashes.
os.environ.setdefault("WEBKIT_DISABLE_DMABUF_RENDERER", "1")

SCRIPT_DIR = Path(__file__).resolve().parent
ROOT_DIR = SCRIPT_DIR.parent
DIST_DIR = (ROOT_DIR / "dist").resolve()
ICON_PATH = SCRIPT_DIR / "quite.svg"

try:
    import gi

    gi.require_version("Gdk", "3.0")
    gi.require_version("Gtk", "3.0")
    WEBKIT_VERSION = None
    for candidate_ver in ("4.1", "4.0"):
        try:
            gi.require_version("WebKit2", candidate_ver)
            WEBKIT_VERSION = candidate_ver
            break
        except ValueError:
            continue
    if WEBKIT_VERSION is None:
        raise ImportError("WebKit2 4.1 or 4.0 not found")
    from gi.repository import Gdk, Gio, GLib, Gtk, WebKit2
except (ImportError, ValueError) as exc:
    sys.stderr.write(f"ERROR: GTK3 / WebKit2 Python packages not found ({exc}).\n")
    sys.stderr.write("Kali / Debian / Ubuntu: sudo apt install python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1\n")
    sys.stderr.write("Fedora:                 sudo dnf install python3-gobject gtk3 webkit2gtk4.1\n")
    sys.stderr.write("CachyOS / Arch Linux:   sudo pacman -S python python-gobject gtk3 webkit2gtk-4.1\n")
    sys.exit(1)

EXACT_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
}


def _guess_content_type(file_path: Path) -> str:
    ext = file_path.suffix.lower()
    if ext in EXACT_MIME_TYPES:
        return EXACT_MIME_TYPES[ext]
    guessed, _ = mimetypes.guess_type(str(file_path))
    return guessed or "application/octet-stream"


def _resolve_dist_file(raw_path: str) -> Path | None:
    rel = unquote(raw_path or "/").lstrip("/")
    if not rel or rel.endswith("/"):
        rel = "index.html"
    candidate = (DIST_DIR / rel).resolve()
    # Path traversal protection
    if candidate != DIST_DIR and DIST_DIR not in candidate.parents:
        return None
    if candidate.is_file():
        return candidate
    fallback = DIST_DIR / "index.html"
    return fallback if fallback.is_file() else None


def _on_uri_request(request: "WebKit2.URISchemeRequest") -> None:
    uri = request.get_uri()
    parsed = urlsplit(uri)
    file_path = _resolve_dist_file(parsed.path)
    if file_path is None:
        request.finish_error(
            GLib.Error.new_literal(
                Gio.io_error_quark(),
                "File not found",
                Gio.IOErrorEnum.NOT_FOUND,
            )
        )
        return

    data = file_path.read_bytes()
    content_type = _guess_content_type(file_path)
    stream = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(data))
    request.finish(stream, len(data), content_type)


def _extract_decision_uri(decision) -> str | None:
    try:
        nav = decision.get_navigation_action()
        if nav is not None:
            return nav.get_request().get_uri()
    except Exception:
        pass
    try:
        req = decision.get_request()
        if req is not None:
            return req.get_uri()
    except Exception:
        pass
    return None


def _on_decide_policy(_webview, decision, decision_type) -> bool:
    if decision_type in (
        WebKit2.PolicyDecisionType.NAVIGATION_ACTION,
        WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION,
    ):
        uri = _extract_decision_uri(decision) or ""
        if uri.startswith("http://") or uri.startswith("https://"):
            webbrowser.open(uri)
            decision.ignore()
            return True
        if decision_type == WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION:
            decision.ignore()
            return True
    return False


def _sanitize_download_name(suggested: str | None) -> str:
    base = Path(suggested or "quite-file").name
    cleaned = "".join(ch for ch in base if ord(ch) >= 32 and ch not in '/\\').strip()
    return cleaned[:120] or "quite-file"


def _unique_download_path(directory: Path, filename: str) -> Path:
    candidate = directory / filename
    if not candidate.exists():
        return candidate
    stem = candidate.stem
    suffix = candidate.suffix
    for idx in range(1, 1000):
        alt = directory / f"{stem} ({idx}){suffix}"
        if not alt.exists():
            return alt
    return directory / f"{stem}-{os.getpid()}{suffix}"


def _on_decide_destination(download, suggested_filename: str) -> bool:
    downloads_raw = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)
    downloads_dir = Path(downloads_raw) if downloads_raw else (Path.home() / "Downloads")
    downloads_dir.mkdir(parents=True, exist_ok=True)
    safe_name = _sanitize_download_name(suggested_filename)
    dest_path = _unique_download_path(downloads_dir, safe_name)
    download.set_destination(dest_path.as_uri())
    return True


def _on_download_started(_context, download) -> None:
    download.connect("decide-destination", _on_decide_destination)


def _create_persistent_context() -> "WebKit2.WebContext":
    data_base = Path(GLib.get_user_data_dir()) / "quite" / "webview"
    cache_base = Path(GLib.get_user_cache_dir()) / "quite" / "webview"
    try:
        data_base.mkdir(parents=True, exist_ok=True)
        cache_base.mkdir(parents=True, exist_ok=True)
        os.chmod(data_base.parent, 0o700)
        os.chmod(data_base, 0o700)
    except OSError:
        pass

    try:
        data_manager = WebKit2.WebsiteDataManager(
            base_data_directory=str(data_base),
            base_cache_directory=str(cache_base),
        )
        return WebKit2.WebContext.new_with_website_data_manager(data_manager)
    except Exception:
        return WebKit2.WebContext.get_default()


def _on_load_failed(_webview, _event, failing_uri: str, error) -> bool:
    sys.stderr.write(f"ERROR: Failed to load page ({failing_uri}): {error}\n")
    return False


def _show_error_dialog(message: str) -> None:
    dialog = Gtk.MessageDialog(
        parent=None,
        flags=0,
        message_type=Gtk.MessageType.ERROR,
        buttons=Gtk.ButtonsType.OK,
        text="Could not open Quite",
    )
    dialog.format_secondary_text(message)
    dialog.run()
    dialog.destroy()


def main() -> None:
    if "--check" in sys.argv:
        ok = (DIST_DIR / "index.html").is_file()
        print(f"WebKit2: {WEBKIT_VERSION}, dist: {DIST_DIR}, ok: {ok}")
        sys.exit(0 if ok else 1)

    if not (DIST_DIR / "index.html").is_file():
        msg = (
            f"index.html was not found in '{DIST_DIR}'.\n"
            "Please reinstall the Quite package (.deb, .rpm, or .pkg.tar.zst)."
        )
        sys.stderr.write(f"ERROR: {msg}\n")
        _show_error_dialog(msg)
        sys.exit(1)

    GLib.set_prgname("quite")
    GLib.set_application_name("Quite")

    context = _create_persistent_context()
    security = context.get_security_manager()
    # Register quite:// as a Secure Context so Web Crypto (AES-256-GCM) works fully
    context.register_uri_scheme("quite", _on_uri_request)
    security.register_uri_scheme_as_secure("quite")
    security.register_uri_scheme_as_cors_enabled("quite")
    context.connect("download-started", _on_download_started)

    settings = WebKit2.Settings()
    settings.set_enable_javascript(True)
    settings.set_enable_webgl(False)
    settings.set_enable_developer_extras(False)
    settings.set_allow_file_access_from_file_urls(False)
    settings.set_enable_write_console_messages_to_stdout(False)
    try:
        settings.set_enable_html5_local_storage(True)
    except Exception:
        pass
    try:
        settings.set_enable_html5_database(True)
    except Exception:
        pass

    webview = WebKit2.WebView.new_with_context(context)
    webview.set_settings(settings)

    bg = Gdk.RGBA()
    bg.parse("#0c0c0e")
    webview.set_background_color(bg)
    webview.connect("decide-policy", _on_decide_policy)
    webview.connect("load-failed", _on_load_failed)

    window = Gtk.Window(title="Quite")
    window.set_default_size(1280, 820)
    window.set_position(Gtk.WindowPosition.CENTER)
    try:
        window.set_wmclass("quite", "Quite")
    except Exception:
        pass
    try:
        if ICON_PATH.is_file():
            window.set_icon_from_file(str(ICON_PATH))
        else:
            window.set_icon_name("quite")
    except Exception:
        pass

    window.add(webview)
    window.connect("destroy", Gtk.main_quit)

    webview.load_uri("quite://app/index.html")
    window.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
