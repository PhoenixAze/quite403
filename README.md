# Quite

Linux üçün anonim, ucdan-uca şifrələnmiş (**E2E AES-256-GCM**) qrup mesajlaşma proqramı. Hesab, telefon nömrəsi və ya şəxsi mesajlaşma (DM) yoxdur. Bütün mesaj və fayllar **24 saatdan sonra** verilənlər bazasından avtomatik silinir.

---

## Əsas Xüsusiyyətlər

- **Ucdan-uca şifrələmə (E2E):** Şifrədən cihazda `PBKDF2` (310 000 dövr, SHA-256) ilə `AES-256-GCM` açarı çıxarılır. Server heç vaxt açıq mətni və ya şifrəni görmür.
- **10 rəqəmli anonim qruplar:** Qoşulmaq üçün sadəcə **qrup ID**, **nick** və **qrup şifrəsi** (ən azı 10 simvol) lazımdır.
- **Admin təsdiqi:** Qrup şifrəsi doğru olsa belə, admin icazə vermədən heç kim söhbətə daxil ola bilmir.
- **Brute-force qorunması:** Qrup axtarışı zamanı `password_verifier` və şifrəli başlıq qaytarılmır (offline təxmin mümkün deyil); ardıcıl **5 səhv şifrə cəhdindən** (qrup üzrə 20) sonra qoşulma **15 dəqiqə** müvəqqəti bloklanır.
- **Qorunan verilənlər bazası girişi:** Bütün cədvəllərə birbaşa `anon` giriş bağlıdır; bütün sorğular yalnız token və şifrə yoxlayan RPC funksiyaları ilə icra olunur.
- **Sessiyanın yadda saxlanması (istəyə bağlı):** Girişdə **Sessiyanı bu cihazda saxla** seçili olduqda proqramı bağlayıb yenidən açdıqda söhbət bərpa olunur. Söndürdükdə açar yalnız RAM-da qalır. **Çıx və açarı sil** seçildikdə sessiya cihazdan dərhal silinir.
- **Şifrəli fayl paylaşımı:** Fayllar göndərilməzdən əvvəl cihazda şifrələnir, endirildikdə cihazda açılır (`~/Downloads`).
- **24 saatlıq avtomatik silinmə:** Vaxtı bitmiş mesaj, fayl və sorğular həm müştəri tərəfində gizlədilir, həm də bazadan silinir.
- **Yerli Linux pəncərəsi:** `.deb` / `.rpm` paketi lokal server açmır — birbaşa GTK3 / WebKit2 pəncərəsində (`quite://app/`) işləyir.

---

## Quraşdırma (Linux)

GitHub **Releases** bölməsindən sisteminizə uyğun paketi yükləyib quraşdırın:

### Kali / Ubuntu / Debian (`.deb`)

```bash
sudo apt install ~/Downloads/quite_*.deb
```

### Fedora / RHEL (`.rpm`)

```bash
sudo dnf install ~/Downloads/quite-*.rpm
```

### Açmaq

- Tətbiqlər menyusundan **Quite** seçin, və ya
- Terminalda `quite` əmrini icra edin.

### Silmək (Uninstall)

```bash
# Kali / Ubuntu / Debian
sudo apt remove quite

# Fedora / RHEL
sudo dnf remove quite
```

> **Qeyd:** Əvvəldən əl ilə quraşdırılmış köhnə faylları təmizləmək üçün:
> ```bash
> rm -rf ~/quite ~/quite403 ~/.local/bin/quite ~/.local/bin/sessiz \
>   ~/.local/share/applications/quite.desktop ~/.local/share/applications/sessiz.desktop \
>   ~/Desktop/Quite.desktop ~/Desktop/Səssiz.desktop \
>   ~/.local/share/icons/hicolor/scalable/apps/quite.svg
> ```

---

## İstifadə Qaydası

1. **Qrup yarat:** `Qrup yarat` bölməsində 10 rəqəmli ID, admin nick, istəyə bağlı qrup adı və güclü şifrə (ən azı 10 simvol) təyin edin.
2. **Qrupa qoşul:** `Qrupa qoşul` bölməsində 10 rəqəmli ID-ni daxil edin, nick və qrup şifrəsini yazıb sorğu göndərin.
3. **Təsdiq:** Admin yan paneldəki **Gözləyən sorğular** bölməsindən **İcazə ver** və ya **Rədd et** seçir.
4. **Çıxış:** Qrupdan tam çıxmaq və cihazdakı şifrə açarını silmək üçün **Çıx və açarı sil** düyməsini sıxın.

---

## Tərtibatçılar üçün (Mənbə koddan işə salmaq)

### 1. Asılılıqları quraşdırın

```bash
npm install
```

### 2. Mühit dəyişənləri (`.env`)

`.env.example` faylından `.env` yaradın:

```env
VITE_SUPABASE_URL=https://layiheniz.supabase.co
VITE_SUPABASE_ANON_KEY=public_anon_acariniz
```

> `.env` boş buraxılarsa, veb önizləmə avtomatik olaraq lokal relay server rejimində (`server.ts`, yaddaşdaxili müvəqqəti yaddaş) işləyir.

### 3. İşə salmaq, yığmaq və yoxlamaq

```bash
# Development server (port 3000)
npm run dev

# Production build
npm run build

# Tip yoxlaması
npm run lint

# Unit testlər
npx tsx --test src/lib/crypto.test.ts src/lib/validation.test.ts src/lib/sessionStorage.test.ts
```

---

## Layihə Sahibi üçün (Supabase & GitHub Releases)

1. Supabase layihənizdə **SQL Editor** bölməsini açıb [`supabase/schema.sql`](supabase/schema.sql) faylını **Run** edin.
   - Bu skript idempotentdir (təkrar icra olunsa da xəta vermir).
   - Bütün cədvəlləri, RLS qaydalarını, admin RPC funksiyalarını, `sessiz-files` Storage bucket-ni, Realtime yayımını və `pg_cron` 24 saatlıq təmizləmə işini qurur.
2. GitHub **Settings → Secrets and variables → Actions → Secrets** bölməsinə əlavə edin:
   - `VITE_SUPABASE_URL` — Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` — Supabase **anon / publishable** public açar (*`service_role` və ya `secret` açar əlavə etməyin*)
3. Yeni versiya tag-ı göndərin:

```bash
git tag v1.0.1
git push origin v1.0.1
```

GitHub Actions avtomatik olaraq `.deb`, `.rpm`, Windows (`.exe` / `.msi`) və Android (`.apk`) paketlərini yığıb **Releases** bölməsinə yükləyəcək.

### Windows & Android (Tauri v2)

Layihəyə **Tauri v2** konfiqurasiyası (`src-tauri/`) və GitHub Actions iş axını (`.github/workflows/release-tauri.yml`) əlavə olunub:

- **Windows:** `v*` tag-ı göndərdikdə (və ya Actions → `Build Quite Windows & Android` → **Run workflow**) `quite-*.exe` (NSIS) və `quite-*.msi` quraşdırıcıları yığılır.
- **Android:** `quite-*-android-arm64.apk` faylı yığılır.
  - İmzalama açarları (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) əlavə edilməyibsə, birbaşa telefona yükləmək üçün **debug-signed** APK yaradılır.
  - İstehsal (production) buraxılışı üçün öz keystore faylınızı base64 formatında GitHub Secrets-ə əlavə edin.

Lokal olaraq yığmaq üçün (Rust + Node 22 tələb olunur):

```bash
# Windows (Windows maşında)
npm run tauri:build

# Android (Android SDK + NDK tələb olunur)
npm run tauri:android:init
npm run tauri:android:build
```

---

## Təhlükəsizlik və Məxfilik

- Raw qrup şifrəsi heç vaxt nə serverə göndərilir, nə də diskdə saxlanılır.
- Sessiyanı bərpa etmək üçün yalnız şifrədən törədilmiş açar (JWK) və sessiya tokenləri istifadəçinin öz cihazındakı qorunan lokal yaddaşında (`~/.local/share/quite/webview`, `0700` icazəli) saxlanılır.
- **Çıx və açarı sil** seçildikdə, admin sizi qrupdan çıxardıqda və ya qrup silindikdə lokal sessiya və açar avtomatik təmizlənir.
