# Quite

Linux üçün anonim, ucdan-uca şifrələnmiş (E2E) qrup mesajlaşma proqramı. DM yoxdur, mesaj və fayllar 24 saatdan sonra bazadan tamamilə silinir. İstifadəçilər qoşulmaq üçün sadəcə **10 rəqəmli qrup ID**, **nick** və **qrup şifrəsi** daxil edirlər (heç bir `localhost` açılmır).

## Quraşdırma (Kali Linux, Debian, Ubuntu, Arch, Fedora)

```bash
git clone https://github.com/PhoenixAze/quite403.git
cd quite403
bash install.sh
```

`install.sh` ilk quraşdırmada bir dəfə **Supabase Project URL** və **anon public key** soruşur (`.env` faylına yazır), proqramı yığır, **Desktop**-a **Quite** ikonunu və **Proqramlar menyusuna** (*Internet → Quite*) əlavə edir.

### Açmaq

- **Desktop**-dakı **Quite** ikonuna klikləyin
- və ya **Tətbiqlər menyusundan** **Quite** seçin
- və ya terminalda yazın:

```bash
quite
```

## Hazır paketlə (npm olmadan)

Releases bölməsindən `quite-linux.tar.gz` faylını yükləyin:

```bash
tar -xzf quite-linux.tar.gz
bash install.sh
```

## Supabase Qurulumu

1. [supabase.com](https://supabase.com) saytında yeni pulsuz layihə yaradın.
2. **SQL Editor**-da [`supabase/schema.sql`](supabase/schema.sql) faylının **bütün məzmununu** yapışdırıb **Run** edin.
3. **Project Settings → API** bölməsindən **Project URL** və **anon public key** dəyərlərini `install.sh` zamanı daxil edin (GitHub Releases üçün repo **Settings → Secrets** bölməsində `VITE_SUPABASE_URL` və `VITE_SUPABASE_ANON_KEY` kimi əlavə edin).
