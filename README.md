# Quite

Linux üçün anonim, ucdan-uca şifrələnmiş (E2E) qrup mesajlaşma proqramı. DM yoxdur, mesaj və fayllar 24 saatdan sonra bazadan tamamilə silinir. İstifadəçilər qoşulmaq üçün sadəcə **10 rəqəmli qrup ID**, **nick** və **qrup şifrəsi** daxil edirlər (heç bir `localhost` açılmır).

## Quraşdırma (Hazır paket — URL, açar və npm lazım deyil)

1. GitHub **Releases** bölməsindən `quite-linux.tar.gz` faylını yükləyin.
2. Terminalda açın və quraşdırın:

```bash
mkdir -p ~/quite && tar -xzf quite-linux.tar.gz -C ~/quite
cd ~/quite
bash install.sh
```

`install.sh` proqramı **Desktop**-a (**Quite** ikonu), **Proqramlar menyusuna** (*Internet → Quite*) və terminalda `quite` əmrinə əlavə edir.

### Açmaq

- **Desktop**-dakı **Quite** ikonuna klikləyin
- və ya **Tətbiqlər menyusundan** **Quite** seçin
- və ya terminalda yazın:

```bash
quite
```

## Silmək (Uninstall)

```bash
rm -rf ~/quite ~/quite403 ~/.local/bin/quite ~/.local/bin/sessiz ~/.local/share/applications/quite.desktop ~/.local/share/applications/sessiz.desktop ~/Desktop/Quite.desktop ~/Desktop/Səssiz.desktop
```

## Mənbə kodundan quraşdırma (yalnız layihə sahibi üçün)

```bash
git clone https://github.com/PhoenixAze/quite403.git
cd quite403
bash install.sh
```

### GitHub-da hazır Release hazırlamaq

1. [supabase.com](https://supabase.com) saytında yeni layihə açın və **SQL Editor**-da [`supabase/schema.sql`](supabase/schema.sql) faylını **Run** edin.
2. GitHub repoda **Settings → Secrets and variables → Actions** bölməsinə bu iki dəyəri əlavə edin:
   - `VITE_SUPABASE_URL` — Supabase **Project URL**
   - `VITE_SUPABASE_ANON_KEY` — Supabase **anon public key** (*`secret` / `service_role` yazmayın!*)
3. Yeni release tag-ı göndərin:

```bash
git tag v1.0.0
git push origin v1.0.0
```

GitHub Actions avtomatik olaraq `quite-linux.tar.gz` paketini **Releases** bölməsinə yükləyəcək.
