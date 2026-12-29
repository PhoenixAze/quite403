# Quite

Anonymous, end-to-end encrypted (**E2E AES-256-GCM**) group messaging app for Linux, Windows, and Android. No accounts, phone numbers, or direct messages (DMs). All messages and files are **automatically deleted after 24 hours**.

---

## Key Features

- **End-to-end encryption (E2E):** Your device derives an `AES-256-GCM` key from the group password using `PBKDF2` (310,000 iterations, SHA-256). The server never sees plaintext messages or the raw password.
- **10-digit anonymous groups:** To join, you only need a **10-digit Group ID**, a **nickname**, and the **group password** (at least 10 characters).
- **Admin approval:** Even with the right group password, nobody can enter the chat until the group admin approves their request.
- **Brute-force protection:** Group lookups do not expose the password verifier or encrypted group title (preventing offline guessing). After **5 consecutive wrong password attempts** (20 per group), joining is temporarily locked for **15 minutes**.
- **Protected database access:** Direct anonymous table access is disabled; all requests go exclusively through token- and password-verified RPC functions.
- **Multi-group workspace:** Join or create multiple encrypted groups at the same time and switch between them from the left rail.
- **Unique nicknames & anti-flood:** Case-insensitive unique nicknames are enforced per group. Server-side slow mode, burst limits, and admin mute controls protect against message spam/brute force.
- **Optional session persistence:** When **Remember session on this device** is enabled, your chat session is restored after restarting the app. When disabled, the key stays in RAM only and clears when closed. Clicking **Leave this group** removes you from the server member list, frees your nickname, and wipes the local key immediately.
- **Encrypted file sharing (1–100 MB):** Files are encrypted on your device before upload and decrypted locally when downloaded (`~/Downloads`). Admins can adjust the per-group upload limit between **1 MB and 100 MB** or disable uploads (note: Supabase Free tier caps single Storage objects at 50 MB; Pro+ supports 100 MB+).
- **24-hour auto-deletion:** Expired messages, files, and join requests are hidden on the client and purged from the server automatically.
- **Native Linux window:** The `.deb` / `.rpm` / `.pkg.tar.zst` packages do not start a local server — the app runs directly inside a native GTK3 / WebKit2 window (`quite://app/`).

---

## Installation

Download the package for your system from **Releases**.

### Kali / Ubuntu / Debian (`.deb`)

```bash
sudo apt install ~/Downloads/quite_*.deb
```

### Fedora / RHEL (`.rpm`)

```bash
sudo dnf install ~/Downloads/quite-*.rpm
```

### CachyOS / Arch Linux (`.pkg.tar.zst`)

```bash
sudo pacman -U ~/Downloads/quite-*.pkg.tar.zst
```

*(Optional for inline MP4/MKV video previews: `sudo pacman -S --needed gst-plugins-good gst-plugins-bad gst-libav`.)*

### Windows

Download and run the `quite-*.exe` or `quite-*.msi` installer from **Releases**.

### Android

Download and install the `quite-*-android-arm64.apk` file from **Releases**.

### Launching (Linux)

- Select **Quite** from your Applications menu, or
- Run `quite` in your terminal.

### Uninstalling (Linux)

```bash
# Kali / Ubuntu / Debian
sudo apt remove quite

# Fedora / RHEL
sudo dnf remove quite

# CachyOS / Arch Linux
sudo pacman -R quite
```

---

## Updating to a New Version

Download the latest package from **Releases** and install it over the existing version (your saved device sessions stay intact unless you click **Leave this group**):

### Kali / Ubuntu / Debian (`.deb`)

```bash
sudo apt install ~/Downloads/quite_*.deb
```

### Fedora / RHEL (`.rpm`)

```bash
sudo dnf upgrade ~/Downloads/quite-*.rpm
```

### CachyOS / Arch Linux (`.pkg.tar.zst`)

```bash
sudo pacman -U ~/Downloads/quite-*.pkg.tar.zst
```

### Windows

Download and run the latest `quite-*.exe` or `quite-*.msi` installer. It replaces the previous version automatically.

### Android

Download and install the latest `quite-*-android-arm64.apk` over the existing app (no uninstall needed unless the signing key changed).

### Updating from Source (Linux)

```bash
git pull
npm install --legacy-peer-deps
npm run build
bash linux/install-desktop.sh
```

Or on CachyOS / Arch Linux using `PKGBUILD`:

```bash
npm run build
cd linux && makepkg -si
```



## How to Use

1. **Create a group:** In the **Create group** tab, choose a 10-digit Group ID, an admin nickname, an optional group name, and a strong password (at least 10 characters).
2. **Join a group:** In the **Join group** tab, enter the 10-digit Group ID, then provide your nickname and the group password to send a join request.
3. **Approve members:** Admins open the **Pending requests** section in the sidebar and select **Approve** or **Reject**.
4. **Admin settings:** Click **Settings** to change the group password, adjust the file upload limit (1–100 MB), configure slow mode / anti-flood limits, lock new joins, promote/demote co-admins, mute members, or clear chat history.
5. **Leave a group:** Click **Leave this group** to remove yourself from the group's member list, free your nickname, and wipe the encryption key from your device.

---

## Security & Privacy

- The raw group password is never sent to the server or written to disk.
- If you enable session persistence, only the derived key (JWK) and session tokens are stored in your device's protected local app storage (`~/.local/share/quite/webview` on Linux, mode `0700`).
- Selecting **Leave this group**, being removed by an admin, or having the group deleted automatically wipes the local session and key.
