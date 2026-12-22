# Səssiz — Linux üçün Anonim, Ucdan-uca Şifrələnmiş (E2E) Qrup Mesajlaşması

**Səssiz** — anonimlik və məxfilik məqsədi ilə hazırlanmış, **DM (şəxsi mesaj) anlayışı olmayan**, yalnız **10 rəqəmli qrup ID**, **şifrə** və **admin təsdiqi** ilə işləyən ucdan-uca şifrələnmiş (E2E) mesajlaşma proqramıdır. Server və verilənlər bazası kimi **Supabase** istifadə edir (həmçinin lokal yoxlama üçün daxili Express + SSE relay serveri mövcuddur).

---

## Əsas Xüsusiyyətlər

- **DM (şəxsi yazışma) yoxdur**: Bütün ünsiyyət yalnız anonim qrup otaqları daxilində aparılır.
- **Hesab və telefon nömrəsi tələb olunmur**: İstifadəçi qrupa qoşulmazdan əvvəl yalnız özünə **nick** (2–24 simvol) seçir.
- **URL + 10 rəqəmli ID ilə giriş**: Proqram açıldıqda birbaşa **Supabase URL** və **10 rəqəmli Qrup ID** xanaları gəlir.
- **Ucdan-uca şifrələmə (E2E — Web Crypto API)**:
  - Qrup şifrəsindən cihaz daxilində `PBKDF2 (SHA-256, 120 000 dövr)` ilə **AES-256-GCM** açarı yaradılır.
  - Şifrə və açar **heç vaxt serverə göndərilmir** və `localStorage`/`sessionStorage`-də saxlanılmır (yalnız RAM-da tutulur).
  - Bütün mesajlar, qrup adları, fayl adları və fayl baytları göndərilməzdən əvvəl cihazda şifrələnir.
- **İki mərhələli giriş qorunması**:
  1. Düzgün `Supabase URL` + `10 rəqəmli Qrup ID` + `Qrup şifrəsi` (lokal yoxlanılır).
  2. Şifrə doğru olsa belə, **qrup admini** giriş sorğusunu təsdiqləmədən otağa daxil olmaq mümkün deyil.
- **24 saatdan sonra avtomatik silinmə**:
  - Hər mesaj və fayl göndərildiyi andan etibarən **24 saatlıq** `expires_at` vaxtı alır.
  - Supabase tərəfində `pg_cron` işi hər 15 dəqiqədən bir vaxtı bitmiş mesajları, fayl metadata-larını, Storage fayllarını və gözləmə sorğularını bazadan tamamilə silir.
  - İnterfeysdə hər mesajın yanında qalan vaxt (`23s 59d`) göstərilir və vaxt bitəndə dərhal yox olur.
- **Öz söhbətini yarat**: Baş səhifənin aşağısındakı **Öz söhbətini yarat** düyməsi ilə URL, 10 rəqəmli ID (avtomatik yaradılan və ya əl ilə yazılan), şifrə və admin nick ilə yeni qrup açılır.

---

## GitHub-dan 1 Əmrlə Quraşdırma (Kali Linux, Debian, Ubuntu, Arch, Fedora)

### Kali Linux / Ubuntu / Debian / Arch / Fedora üçün tez quraşdırma

```bash
git clone https://github.com/<istifadeci-adin>/sessiz.git
cd sessiz
chmod +x install.sh
./install.sh
```

`install.sh` skripti avtomatik olaraq:
- **Node.js 22 LTS** yoxdursa (və ya versiya 20-dən köhnədirsə) sistemə quraşdırır (**Kali Linux**, Debian, Ubuntu, Arch və Fedora dəstəklənir).
- `npm install` və `npm run build` icra edir.
- `~/.local/bin/sessiz` qısa terminal əmrini yaradır.
- **Tətbiqlər menyusuna** (`~/.local/share/applications/sessiz.desktop`) **Səssiz** ikonunu əlavə edir.

### Proqramı işə salmaq

```bash
./linux/start-sessiz.sh
# və ya ~/.local/bin PATH-dadırsa:
sessiz
```

Proqram avtomatik `http://localhost:3000` ünvanında açılacaq (brauzeri özü açır).

### Əl ilə quraşdırma (skript olmadan)

```bash
# Kali Linux / Debian / Ubuntu üçün sistem paketləri
sudo apt update && sudo apt install -y git curl nodejs npm

git clone https://github.com/<istifadeci-adin>/sessiz.git
cd sessiz
npm install
npm run build
NODE_ENV=production ./node_modules/.bin/tsx server.ts
```

> **Kali Linux qeydi:** Əgər `apt install nodejs` köhnə versiya (məs. Node 18) quraşdırıbsa, `./install.sh` skripti NodeSource üzərindən **Node.js 22 LTS**-ə yeniləyəcək.

---

## Linux Masaüstü Paketi (`.AppImage` / `.deb`) Hazırlamaq (İstəyə Bağlı)

Tətbiqi brauzerdən kənar ayrıca Linux masaüstü pəncərəsi kimi yığmaq üçün **Tauri v2** istifadə edə bilərsiniz:

```bash
# Kali / Ubuntu / Debian üçün sistem kitabxanaları
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev

# Tauri CLI quraşdırma
npm install --save-dev @tauri-apps/cli
npx tauri init
# frontendDist olaraq "../dist", build command olaraq "npm run build" seçin

# Linux paketi yığmaq (.deb və .AppImage)
npx tauri build
```

Nəticə faylları `src-tauri/target/release/bundle/` qovluğunda yaranacaq.

---

## Yeni Supabase Hesabı ilə Qurulum (Addım-addım)

Bəli — **yeni pulsuz Supabase hesabı açıb `supabase/schema.sql` faylını icra etmək kifayətdir.** Başqa heç bir backend kodu yazmaq və ya server icarəyə götürmək lazım deyil.

1. [supabase.com](https://supabase.com) saytında hesab açın və **New Project** düyməsi ilə yeni layihə yaradın.
2. Layihə hazır olduqdan sonra sol menyudan **SQL Editor → New query** açın.
3. Bu repodakı [`supabase/schema.sql`](supabase/schema.sql) faylının **bütün məzmununu** yapışdırıb **Run** düyməsini sıxın. (Fayl idempotentdir — təkrar icra etsəniz də xəta vermir.)
   - Bu skript `rooms`, `members`, `join_requests`, `encrypted_files`, `messages` cədvəllərini, RLS qaydalarını, admin/üzv RPC funksiyalarını, `sessiz-files` Storage bucket-ni, Realtime yayımını və **24 saatlıq avtomatik silinmə** (`pg_cron`) işini özü qurur.
   - *Qeyd:* Əgər nəticədə `pg_cron aktiv edilə bilmədi` xəbərdarlığı görsəniz, **Database → Extensions** bölməsində `pg_cron` axtarıb aktiv edin və `schema.sql` faylını bir dəfə də **Run** edin.
4. **Project Settings → API** bölməsindən bu iki məlumatı götürün:
   - **Project URL** (məsələn: `https://xyzabc.supabase.co`)
   - **anon public key** (bu ictimai açardır; təhlükəsizlik E2E şifrələmə və admin token hash-i ilə təmin olunur — **`service_role` açarını heç vaxt proqrama yazmayın!**)
5. Proqramda **Supabase URL** və **Anon açar** xanalarına bu iki dəyəri daxil edib qrup yaradın və ya qrupa qoşulun.

---

## İstifadə Qaydası

### Qrup yaratmaq (Admin)
1. Proqramı açın və aşağıdakı **Öz söhbətini yarat** düyməsinə basın.
2. **Supabase URL** (və Supabase istifadə edirsinizsə **Anon açar**) daxil edin.
   - *Tez test üçün*: `Lokal serveri doldur` düyməsi ilə daxili real-time serverdən dərhal istifadə edə bilərsiniz (eyni brauzerdə iki tab açaraq admin təsdiqini canlı sınamaq olar).
3. **10 rəqəmli Qrup ID** yaradın (və ya özünüz yazın).
4. **Admin Nick** və ən azı 6 simvolluq **Qrup şifrəsi** təyin edib **Qrupu yarat və daxil ol** düyməsini basın.
5. Qrupa qoşulmaq istəyən insanlara yalnız **URL**, **10 rəqəmli ID** və **şifrəni** təhlükəsiz kanalla ötürün.

### Qrupa qoşulmaq (Üzv)
1. Proqram açıldıqda **Supabase URL** və **10 rəqəmli Qrup ID** daxil edib **Qrupu yoxla və davam et** basın.
2. Qrup tapıldıqdan sonra özünüzə **Nick** seçin və **Qrup şifrəsini** yazın.
3. **Admin təsdiqi üçün sorğu göndər** düyməsini basın və gözləmə otağında qalın.
4. Admin yan paneldəki **Gözləyən sorğular** bölməsindən **İcazə ver** basan kimi avtomatik olaraq şifrəli otağa daxil olacaqsınız.

---

## Testlərin İcrası

```bash
# Şifrələmə (E2E) və doğrulama / TTL unit testləri
npx --yes tsx --test src/lib/crypto.test.ts src/lib/validation.test.ts

# TypeScript yoxlaması
npm run lint

# Vite istehsalat yığımı
npm run build
```

---

## Təhlükəsizlik Qeydləri

- Server (`Supabase` və ya lokal `relay`) **heç vaxt** açıq mesaj mətni, fayl adı, şifrəsiz fayl baytları və ya qrup şifrəsini görmür.
- `Çıx və açarı sil` düyməsi basıldıqda və ya səhifə yeniləndikdə E2E şifrə açarı RAM-dan tamamilə silinir.
- Daxili lokal relay serveri yaddaş-daxili (ephemeral) işləyir; server dayandırıldıqda bütün şifrəli məlumatlar sıfırlanır. Uzunmüddətli və müxtəlif cihazlar arası istifadə üçün **Supabase** layihənizi qoşun.
- Fayl ölçüsü limiti: Supabase rejimində **10 MB**, lokal relay rejimində **5 MB**.
