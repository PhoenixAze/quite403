#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"

echo "==> Quite quraşdırılır..."

# 1. Yerli Linux pəncərəsi üçün GTK3 + WebKit2 yoxla (localhost/server açılmır)
check_webkit() {
  python3 -c "import gi; gi.require_version('Gtk', '3.0'); gi.require_version('WebKit2', '4.1')" >/dev/null 2>&1 ||
  python3 -c "import gi; gi.require_version('Gtk', '3.0'); gi.require_version('WebKit2', '4.0')" >/dev/null 2>&1
}

if ! command -v python3 >/dev/null 2>&1 || ! check_webkit; then
  echo "==> Masaüstü pəncərə paketləri quraşdırılır (GTK3 / WebKit2)..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -y
    sudo apt-get install -y python3 python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1 || \
      sudo apt-get install -y python3 python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.0
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -S --needed --noconfirm python python-gobject gtk3 webkit2gtk-4.1
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y python3 python3-gobject gtk3 webkit2gtk4.1
  else
    echo "XƏTA: python3-gi və WebKit2 (4.1/4.0) paketlərini əl ilə quraşdırın."
    exit 1
  fi
fi

# 2. Yalnız hazır dist/ yoxdursa bir dəfə yığ (GitHub Releases paketində npm lazım olmur!)
if [ ! -f "$APP_DIR/dist/index.html" ]; then
  if [ ! -f "$APP_DIR/.env" ]; then
    echo ""
    echo "==> Supabase bağlantısı (bir dəfə daxil edilir, proqrama yerləşdirilir):"
    read -r -p "Supabase Project URL: " SB_URL
    read -r -p "Supabase anon public key: " SB_KEY
    cat > "$APP_DIR/.env" <<EOF
VITE_SUPABASE_URL="${SB_URL}"
VITE_SUPABASE_ANON_KEY="${SB_KEY}"
EOF
    chmod 600 "$APP_DIR/.env"
  fi

  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "==> Node.js və npm quraşdırılır (bir dəfəlik yığım üçün)..."
    if command -v apt-get >/dev/null 2>&1; then
      sudo apt-get update -y
      sudo apt-get install -y nodejs npm
    elif command -v pacman >/dev/null 2>&1; then
      sudo pacman -S --needed --noconfirm nodejs npm
    elif command -v dnf >/dev/null 2>&1; then
      sudo dnf install -y nodejs npm
    else
      echo "XƏTA: Node.js və npm tapılmadı."
      exit 1
    fi
  fi
  echo "==> Proqram yığılır..."
  npm install --legacy-peer-deps --no-audit --no-fund
  npm run build
fi

# 3. Desktop və Proqramlar menyusuna əlavə et
bash "$APP_DIR/linux/install-desktop.sh"
echo ""
echo "==> Hazırdır! Quite pəncərəsini açmaq üçün Desktop-dakı ikona klikləyin və ya 'quite' yazın."
