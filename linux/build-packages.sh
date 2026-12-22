#!/usr/bin/env bash
set -euo pipefail

# İstifadə: bash linux/build-packages.sh 1.0.0
# Çıxış:
#   release-out/quite_<VERSION>_all.deb        (Kali / Ubuntu / Debian)
#   release-out/quite-<VERSION>-1.noarch.rpm   (Fedora / RHEL)

RAW_VERSION="${1:-1.0.0}"
VERSION="${RAW_VERSION#v}"
# Debian/RPM versiya qaydaları üçün yalnız təmiz simvollar saxla
if ! [[ "$VERSION" =~ ^[0-9]+(\.[0-9]+){0,3}$ ]]; then
  echo "XƏTA: Yanlış versiya formatı: '$RAW_VERSION' (məs: 1.0.0)"
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist"
OUT_DIR="$ROOT_DIR/release-out"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

if [ ! -f "$DIST_DIR/index.html" ]; then
  echo "XƏTA: dist/index.html tapılmadı. Əvvəlcə 'npm run build' işlədin."
  exit 1
fi

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

# Ortaq fayl ağacı (həm .deb, həm .rpm üçün)
populate_tree() {
  local dest="$1"
  mkdir -p \
    "$dest/opt/quite/linux" \
    "$dest/opt/quite/dist" \
    "$dest/usr/bin" \
    "$dest/usr/share/applications" \
    "$dest/usr/share/icons/hicolor/scalable/apps"

  cp -a "$DIST_DIR/." "$dest/opt/quite/dist/"
  cp "$ROOT_DIR/linux/quite_app.py" "$dest/opt/quite/linux/quite_app.py"
  cp "$ROOT_DIR/linux/quite.svg" "$dest/opt/quite/linux/quite.svg"
  cp "$ROOT_DIR/linux/quite.svg" "$dest/usr/share/icons/hicolor/scalable/apps/quite.svg"
  chmod 755 "$dest/opt/quite/linux/quite_app.py"
  chmod 644 "$dest/opt/quite/linux/quite.svg" "$dest/usr/share/icons/hicolor/scalable/apps/quite.svg"

  cat > "$dest/usr/bin/quite" <<'EOF'
#!/usr/bin/env bash
exec python3 /opt/quite/linux/quite_app.py "$@"
EOF
  chmod 755 "$dest/usr/bin/quite"

  cat > "$dest/usr/share/applications/quite.desktop" <<'EOF'
[Desktop Entry]
Name=Quite
GenericName=Encrypted Group Messenger
Comment=Anonim, ucdan-uca şifrələnmiş (E2E) qrup mesajlaşması
Exec=/usr/bin/quite
Icon=quite
Terminal=false
Type=Application
Categories=Network;InstantMessaging;Chat;
Keywords=quite;encrypted;chat;privacy;e2e;
StartupWMClass=quite
StartupNotify=true
EOF
  chmod 644 "$dest/usr/share/applications/quite.desktop"
}

# =====================================================================
# 1. Debian / Ubuntu / Kali (.deb)
# =====================================================================
if command -v dpkg-deb >/dev/null 2>&1; then
  DEB_ROOT="$WORK_DIR/deb"
  populate_tree "$DEB_ROOT"
  mkdir -p "$DEB_ROOT/DEBIAN"

  INSTALLED_SIZE="$(du -sk "$DEB_ROOT/opt" "$DEB_ROOT/usr" | awk '{s+=$1} END {print s}')"

  cat > "$DEB_ROOT/DEBIAN/control" <<EOF
Package: quite
Version: ${VERSION}
Section: net
Priority: optional
Architecture: all
Installed-Size: ${INSTALLED_SIZE}
Depends: python3, python3-gi, gir1.2-gtk-3.0, gir1.2-webkit2-4.1 | gir1.2-webkit2-4.0, ca-certificates
Maintainer: Quite <noreply@github.com>
Description: Quite — Anonim E2E Qrup Mesajlaşması
 Ucdan-uca şifrələnmiş, 24 saatdan sonra avtomatik silinən qrup mesajlaşması.
 Lokal server açmır; birbaşa yerli GTK3/WebKit2 pəncərəsində açılır.
EOF

  cat > "$DEB_ROOT/DEBIAN/postinst" <<'EOF'
#!/usr/bin/env bash
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
EOF
  chmod 755 "$DEB_ROOT/DEBIAN/postinst"

  cat > "$DEB_ROOT/DEBIAN/postrm" <<'EOF'
#!/usr/bin/env bash
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
EOF
  chmod 755 "$DEB_ROOT/DEBIAN/postrm"

  DEB_FILE="$OUT_DIR/quite_${VERSION}_all.deb"
  dpkg-deb --build --root-owner-group "$DEB_ROOT" "$DEB_FILE"
  echo "==> Yaradıldı: $DEB_FILE"
else
  echo "XƏTA: dpkg-deb tapılmadı (.deb yaradıla bilmədi)."
  exit 1
fi

# =====================================================================
# 2. Fedora / RHEL (.rpm)
# =====================================================================
if command -v rpmbuild >/dev/null 2>&1; then
  RPM_TOP="$WORK_DIR/rpmbuild"
  mkdir -p "$RPM_TOP"/{BUILD,RPMS,SOURCES,SPECS,SRPMS}

  STAGE="$WORK_DIR/rpm-stage"
  populate_tree "$STAGE"

  cat > "$RPM_TOP/SPECS/quite.spec" <<EOF
%define debug_package %{nil}
%define __os_install_post %{nil}

Name:           quite
Version:        ${VERSION}
Release:        1
Summary:        Anonim E2E qrup mesajlasmasi
License:        Proprietary
BuildArch:      noarch
AutoReqProv:    no
Requires:       python3, python3-gobject, gtk3, webkit2gtk4.1, ca-certificates

%description
Ucdan-uca şifrələnmiş, 24 saatdan sonra avtomatik silinən qrup mesajlaşması.
Lokal server açmır; birbaşa yerli GTK3/WebKit2 pəncərəsində açılır.

%install
rm -rf %{buildroot}
mkdir -p %{buildroot}
cp -a ${STAGE}/. %{buildroot}/

%post
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi

%postun
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi

%files
/opt/quite
/usr/bin/quite
/usr/share/applications/quite.desktop
/usr/share/icons/hicolor/scalable/apps/quite.svg
EOF

  rpmbuild --define "_topdir $RPM_TOP" -bb "$RPM_TOP/SPECS/quite.spec"
  cp "$RPM_TOP/RPMS/noarch/quite-${VERSION}-1.noarch.rpm" "$OUT_DIR/"
  echo "==> Yaradıldı: $OUT_DIR/quite-${VERSION}-1.noarch.rpm"
else
  echo "XƏTA: rpmbuild tapılmadı (Ubuntu-da: sudo apt-get install -y rpm)."
  exit 1
fi

ls -lh "$OUT_DIR"
