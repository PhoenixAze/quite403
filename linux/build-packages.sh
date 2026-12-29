#!/usr/bin/env bash
set -euo pipefail
umask 022

# Usage: bash linux/build-packages.sh 1.0.0
# Output:
#   release-out/quite_<VERSION>_all.deb          (Kali / Ubuntu / Debian)
#   release-out/quite-<VERSION>-1.noarch.rpm     (Fedora / RHEL)
#   release-out/quite-<VERSION>-1-any.pkg.tar.zst (CachyOS / Arch Linux)

RAW_VERSION="${1:-1.0.0}"
VERSION="${RAW_VERSION#v}"
# Keep only clean version characters for Debian/RPM packaging rules
if ! [[ "$VERSION" =~ ^[0-9]+(\.[0-9]+){0,3}$ ]]; then
  echo "ERROR: Invalid version format: '$RAW_VERSION' (e.g. 1.0.0)"
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist"
OUT_DIR="$ROOT_DIR/release-out"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

if [ ! -f "$DIST_DIR/index.html" ]; then
  echo "ERROR: dist/index.html not found. Run 'npm run build' first."
  exit 1
fi

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

# Shared directory tree for both .deb and .rpm packages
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
Comment=Anonymous, end-to-end encrypted (E2E) group messaging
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
Description: Quite — Anonymous E2E Group Messaging
 End-to-end encrypted group messaging with 24-hour auto-deletion.
 Opens directly in a native GTK3/WebKit2 window without starting a local server.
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
  echo "==> Created: $DEB_FILE"
else
  echo "ERROR: dpkg-deb not found (.deb could not be built)."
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
Summary:        Anonymous E2E group messaging
License:        Proprietary
BuildArch:      noarch
AutoReqProv:    no
Requires:       python3, python3-gobject, gtk3, webkit2gtk4.1, ca-certificates

%description
End-to-end encrypted group messaging with 24-hour auto-deletion.
Opens directly in a native GTK3/WebKit2 window without starting a local server.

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
  echo "==> Created: $OUT_DIR/quite-${VERSION}-1.noarch.rpm"
else
  echo "ERROR: rpmbuild not found (on Ubuntu: sudo apt-get install -y rpm)."
  exit 1
fi

# =====================================================================
# 3. CachyOS / Arch Linux (.pkg.tar.zst)
# =====================================================================
if command -v bsdtar >/dev/null 2>&1 && command -v zstd >/dev/null 2>&1; then
  ARCH_ROOT="$WORK_DIR/arch"
  populate_tree "$ARCH_ROOT"

  ARCH_SIZE="$(du -sb "$ARCH_ROOT/opt" "$ARCH_ROOT/usr" | awk '{s+=$1} END {print s}')"
  BUILD_DATE="$(date -u +%s)"

  cat > "$ARCH_ROOT/.PKGINFO" <<EOF
# Generated by build-packages.sh
pkgname = quite
pkgbase = quite
pkgver = ${VERSION}-1
pkgdesc = Anonymous, end-to-end encrypted (E2E) group messaging
url = https://github.com/PhoenixAze/quite403
builddate = ${BUILD_DATE}
packager = Quite <noreply@github.com>
size = ${ARCH_SIZE}
arch = any
license = custom:Proprietary
depend = python
depend = python-gobject
depend = gtk3
depend = webkit2gtk-4.1
depend = ca-certificates
optdepend = xdg-utils: open external links in default browser
optdepend = gst-plugins-good: inline audio and video playback codecs
optdepend = gst-plugins-bad: additional media playback codecs
optdepend = gst-libav: MP4/H.264/AAC/MKV video preview codecs
EOF

  cp "$ROOT_DIR/linux/quite.install" "$ARCH_ROOT/.INSTALL"
  chmod 644 "$ARCH_ROOT/.PKGINFO" "$ARCH_ROOT/.INSTALL"

  ARCH_FILE="$OUT_DIR/quite-${VERSION}-1-any.pkg.tar.zst"
  (
    cd "$ARCH_ROOT"
    LC_ALL=C bsdtar --uid 0 --gid 0 --uname root --gname root \
      -czf .MTREE --format=mtree \
      --options='!all,use-set,type,uid,gid,mode,time,size,sha256,link' \
      .PKGINFO .INSTALL opt usr
    chmod 644 .MTREE
    LC_ALL=C bsdtar --uid 0 --gid 0 --uname root --gname root \
      -cf - .PKGINFO .INSTALL .MTREE opt usr | zstd -c -z -q -T0 > "$ARCH_FILE"
  )
  echo "==> Created: $ARCH_FILE"
else
  echo "ERROR: bsdtar and/or zstd not found (on Ubuntu: sudo apt-get install -y libarchive-tools zstd)."
  exit 1
fi

ls -lh "$OUT_DIR"
