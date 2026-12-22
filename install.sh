#!/usr/bin/env bash
set -euo pipefail

# Səssiz — Linux (Kali, Debian, Ubuntu, Arch, Fedora) üçün 1-əmrlə quraşdırıcı
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$APP_DIR"

echo "==> Səssiz quraşdırılır ($APP_DIR)..."

install_node_apt() {
  echo "==> Node.js 22 LTS quraşdırılır (Debian / Ubuntu / Kali Linux)..."
  sudo apt-get update -y
  sudo apt-get install -y ca-certificates curl gnupg
  if [ ! -f /etc/apt/keyrings/nodesource.gpg ]; then
    sudo mkdir -p /etc/apt/keyrings
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" | sudo tee /etc/apt/sources.list.d/nodesource.list >/dev/null
    sudo apt-get update -y
  fi
  sudo apt-get install -y nodejs
  if ! command -v npm >/dev/null 2>&1; then
    echo "==> npm ayrıca quraşdırılır..."
    sudo apt-get install -y npm
  fi
}

NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [ "${NODE_MAJOR}" -ge 20 ]; then
    NEED_NODE=0
    echo "==> Node.js $(node -v) artıq mövcuddur."
  else
    echo "==> Köhnə Node.js versiyası tapıldı ($(node -v)). 22 LTS lazımdır."
  fi
fi

if [ "$NEED_NODE" -eq 1 ]; then
  if command -v apt-get >/dev/null 2>&1; then
    install_node_apt
  elif command -v pacman >/dev/null 2>&1; then
    echo "==> Node.js quraşdırılır (Arch Linux)..."
    sudo pacman -S --needed --noconfirm nodejs npm
  elif command -v dnf >/dev/null 2>&1; then
    echo "==> Node.js quraşdırılır (Fedora)..."
    sudo dnf install -y nodejs npm
  else
    echo "XƏTA: Node.js 20+ tapılmadı. Zəhmət olmasa Node.js 20/22 LTS quraşdırıb yenidən cəhd edin."
    exit 1
  fi
fi

# Kali/Debian sistemlərində nodejs ayrıca paketdə gəldiyindən npm-i ayrıca yoxla
if ! command -v npm >/dev/null 2>&1; then
  echo "==> npm tapılmadı, quraşdırılır..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -y
    sudo apt-get install -y npm
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -S --needed --noconfirm npm
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y npm
  else
    echo "XƏTA: npm tapılmadı. Zəhmət olmasa npm quraşdırıb yenidən cəhd edin."
    exit 1
  fi
fi

echo "==> Paketlər yüklənir (npm install)..."
npm install

echo "==> İnterfeys yığılır (npm run build)..."
npm run build

chmod +x "$APP_DIR/linux/start-sessiz.sh"

# Terminaldan birbaşa "sessiz" yazaraq başlatmaq üçün symlink
mkdir -p "$HOME/.local/bin"
ln -sf "$APP_DIR/linux/start-sessiz.sh" "$HOME/.local/bin/sessiz"

# Linux masaüstü menyusuna (.desktop) əlavə et
mkdir -p "$HOME/.local/share/applications"
cat > "$HOME/.local/share/applications/sessiz.desktop" <<EOF
[Desktop Entry]
Name=Səssiz
Comment=Anonim, ucdan-uca şifrələnmiş (E2E) qrup mesajlaşması
Exec=${APP_DIR}/linux/start-sessiz.sh
Icon=network-wireless-encrypted
Terminal=false
Type=Application
Categories=Network;InstantMessaging;Chat;
Keywords=encrypted;chat;privacy;supabase;e2e;kali;linux;
StartupNotify=true
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi

echo ""
echo "==> Quraşdırma tamamlandı!"
echo "İşə salmaq üçün:"
echo "  1) Terminalda:  $APP_DIR/linux/start-sessiz.sh"
echo "  2) və ya:       sessiz   (əgər ~/.local/bin PATH-dadırsa)"
echo "  3) və ya Tətbiqlər menyusundan 'Səssiz' açın."
echo ""
echo "Qeyd: Öz Supabase serverinizi qoşmaq üçün https://supabase.com ünvanında layihə yaradıb"
echo "      supabase/schema.sql faylını SQL Editor-da icra edin."
