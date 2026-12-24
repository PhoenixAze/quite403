# Quite

Anonymous, end-to-end encrypted (**E2E AES-256-GCM**) group messaging app for Linux, Windows, and Android. No accounts, phone numbers, or direct messages (DMs). All messages and files are **automatically deleted after 24 hours**.

---

## Key Features

- **End-to-end encryption (E2E):** Your device derives an `AES-256-GCM` key from the group password using `PBKDF2` (310,000 iterations, SHA-256). The server never sees plaintext messages or the raw password.
- **10-digit anonymous groups:** To join, you only need a **10-digit Group ID**, a **nickname**, and the **group password** (at least 10 characters).
- **Admin approval:** Even with the right group password, nobody can enter the chat until the group admin approves their request.
- **Brute-force protection:** Group lookups do not expose the password verifier or encrypted group title (preventing offline guessing). After **5 consecutive wrong password attempts** (20 per group), joining is temporarily locked for **15 minutes**.
- **Protected database access:** Direct anonymous table access is disabled; all requests go exclusively through token- and password-verified RPC functions.
- **Optional session persistence:** When **Remember session on this device** is enabled, your chat session is restored after restarting the app. When disabled, the key stays in RAM only. Clicking **Exit and clear key** removes the session immediately.
- **Encrypted file sharing:** Files are encrypted on your device before upload and decrypted locally when downloaded (`~/Downloads`).
- **24-hour auto-deletion:** Expired messages, files, and join requests are hidden on the client and purged from the server automatically.
- **Native Linux window:** The `.deb` / `.rpm` packages do not start a local server — the app runs directly inside a native GTK3 / WebKit2 window (`quite://app/`).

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
```

---

## How to Use

1. **Create a group:** In the **Create group** tab, choose a 10-digit Group ID, an admin nickname, an optional group name, and a strong password (at least 10 characters).
2. **Join a group:** In the **Join group** tab, enter the 10-digit Group ID, then provide your nickname and the group password to send a join request.
3. **Approve members:** The admin opens the **Pending requests** section in the sidebar and selects **Approve** or **Reject**.
4. **Leave a group:** Click **Exit and clear key** to leave the group and wipe the encryption key from your device.

---

## Security & Privacy

- The raw group password is never sent to the server or written to disk.
- If you enable session persistence, only the derived key (JWK) and session tokens are stored in your device's protected local app storage (`~/.local/share/quite/webview` on Linux, mode `0700`).
- Selecting **Exit and clear key**, being removed by the admin, or having the group deleted automatically wipes the local session and key.
