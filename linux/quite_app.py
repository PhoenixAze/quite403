#!/usr/bin/env python3
"""
Quite — Linux üçün yerli (native) masaüstü pəncərə başladıcısı.
Kompüterdə heç bir localhost server və ya açıq port yaratmır.
dist/ fayllarını yaddaşdan birbaşa custom `quite://app/` URI sxemi ilə yükləyir
və Supabase serverinə birbaşa cihazdan HTTPS/WebSocket ilə bağlanır.
"""

import mimetypes
from pathlib import Path
import sys
from urllib.parse import unquote, urlsplit
import webbrowser

try:
    import gi

    gi.require_version("Gtk", "3.0")
    try:
        gi.require_version("WebKit2", "4.1")
    except ValueError:
        gi.require_version("WebKit2", "4.0")
    from gi.repository import Gdk, Gio, GLib, Gtk, WebKit2
except ImportError:
    print("XƏTA: GTK3 / WebKit2 Python paketləri tapılmadı.")
    print("Kali / Debian / Ubuntu üçün quraşdırın:")
    print("  sudo apt update && sudo apt install -y python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1")
    sys.exit(1)

ROOT_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = (ROOT_DIR / "dist").resolve()

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("image/jpeg", ".jpg")
mimetypes.add_type("image/png", ".png")
mimetypes.add_type("font/woff2", ".woff2")


def _resolve_dist_file(raw_path: str) -> Path | None:
    rel = unquote(raw_path or "/").lstrip("/")
    if not rel or rel.endswith("/"):
        rel = "index.html"
    candidate = (DIST_DIR / rel).resolve()
    # Path traversal qoruması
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
        request.finish_error(GLib.Error.new_literal(Gio.io_error_quark(), "Fayl tapılmadı", Gio.IOErrorEnum.NOT_FOUND))
        return

    data = file_path.read_bytes()
    content_type, _ = mimetypes.guess_type(str(file_path))
    if not content_type:
        content_type = "application/octet-stream"
    stream = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(data))
    request.finish(stream, len(data), content_type)


def _on_decide_policy(webview, decision, decision_type) -> bool:
    if decision_type == WebKit2.PolicyDecisionType.NAVIGATION_ACTION:
        nav = decision.get_navigation_action()
        uri = nav.get_request().get_uri()
        if uri.startswith("http://") or uri.startswith("https://"):
            webbrowser.open(uri)
            decision.ignore()
            return True
    elif decision_type == WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION:
        uri = decision.get_request().get_uri()
        if uri.startswith("http://") or uri.startswith("https://"):
            webbrowser.open(uri)
        decision.ignore()
        return True
    return False


def main() -> None:
    if not (DIST_DIR / "index.html").is_file():
        print("XƏTA: 'dist' qovluğu tapılmadı.")
        print("Əvvəlcə 'bash install.sh' icra edin və ya GitHub Releases-dən hazır Quite paketini yükləyin.")
        sys.exit(1)

    GLib.set_prgname("quite")
    GLib.set_application_name("Quite")

    context = WebKit2.WebContext.get_default()
    security = context.get_security_manager()
    # quite:// sxemini Secure Context edirik ki, Web Crypto (AES-256-GCM) tam işləsin
    context.register_uri_scheme("quite", _on_uri_request)
    security.register_uri_scheme_as_secure("quite")
    security.register_uri_scheme_as_cors_enabled("quite")

    settings = WebKit2.Settings()
    settings.set_enable_javascript(True)
    settings.set_enable_webgl(False)
    settings.set_enable_developer_extras(False)
    settings.set_allow_file_access_from_file_urls(False)
    settings.set_enable_write_console_messages_to_stdout(False)

    webview = WebKit2.WebView.new_with_context(context)
    webview.set_settings(settings)

    bg = Gdk.RGBA()
    bg.parse("#0f1115")
    webview.set_background_color(bg)
    webview.connect("decide-policy", _on_decide_policy)

    window = Gtk.Window(title="Quite")
    window.set_default_size(1280, 820)
    window.set_position(Gtk.WindowPosition.CENTER)
    window.set_wmclass("quite", "Quite")
    try:
        window.set_icon_name("network-wireless-encrypted")
    except Exception:
        pass

    window.add(webview)
    window.connect("destroy", Gtk.main_quit)

    webview.load_uri("quite://app/index.html")
    window.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
