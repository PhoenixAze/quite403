#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LAUNCHER="$APP_DIR/linux/quite_app.py"

chmod +x "$LAUNCHER"

# Köhnə Səssiz qısayolları varsa təmizlə
rm -f "$HOME/.local/bin/sessiz" "$HOME/.local/share/applications/sessiz.desktop" "$HOME/Desktop/Səssiz.desktop" 2>/dev/null || true

# 1. Terminal əmri: "quite"
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/quite" <<EOF
#!/usr/bin/env bash
exec python3 "$LAUNCHER" "\$@"
EOF
chmod +x "$HOME/.local/bin/quite"

# 2. İkonu yerləşdir
ICON_SRC="$APP_DIR/linux/quite.svg"
ICON_NAME="network-wireless-encrypted"
if [ -f "$ICON_SRC" ]; then
  ICON_DIR="$HOME/.local/share/icons/hicolor/scalable/apps"
  mkdir -p "$ICON_DIR"
  cp "$ICON_SRC" "$ICON_DIR/quite.svg"
  ICON_NAME="quite"
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -t -f "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1 || true
  fi
fi

# 3. Proqramlar menyusu (Applications Menu)
APPS_DIR="$HOME/.local/share/applications"
mkdir -p "$APPS_DIR"
DESKTOP_FILE="$APPS_DIR/quite.desktop"
cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Name=Quite
GenericName=Encrypted Group Messenger
Comment=Anonim, ucdan-uca şifrələnmiş (E2E) qrup mesajlaşması
Exec=python3 "${LAUNCHER}"
Icon=${ICON_NAME}
Terminal=false
Type=Application
Categories=Network;InstantMessaging;Chat;
Keywords=quite;encrypted;chat;privacy;supabase;e2e;
StartupWMClass=quite
StartupNotify=true
EOF
chmod +x "$DESKTOP_FILE"

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi

# 3. Desktop qısayolu (Kali XFCE / GNOME / KDE)
DESKTOP_DIR=""
if command -v xdg-user-dir >/dev/null 2>&1; then
  DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
fi
if [ -z "$DESKTOP_DIR" ] || [ ! -d "$DESKTOP_DIR" ]; then
  DESKTOP_DIR="$HOME/Desktop"
fi
if [ -d "$DESKTOP_DIR" ]; then
  cp "$DESKTOP_FILE" "$DESKTOP_DIR/Quite.desktop"
  chmod +x "$DESKTOP_DIR/Quite.desktop"
  if command -v gio >/dev/null 2>&1; then
    gio set "$DESKTOP_DIR/Quite.desktop" metadata::trusted true >/dev/null 2>&1 || true
  fi
fi

echo "==> Quite proqramlar menyusuna və Desktop-a əlavə edildi!"
echo "    • Desktop: Quite ikonu"
echo "    • Menyu: Tətbiqlər -> Internet -> Quite"
echo "    • Terminal: quite  (və ya python3 $LAUNCHER)"
