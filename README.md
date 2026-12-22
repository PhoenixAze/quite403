# Quite

Linux üçün anonim, ucdan-uca şifrələnmiş (E2E) qrup mesajlaşma proqramı. DM yoxdur, mesaj və fayllar 24 saatdan sonra bazadan tamamilə silinir. Qoşulmaq üçün sadəcə **10 rəqəmli qrup ID**, **nick** və **qrup şifrəsi** kifayətdir — heç bir `localhost`, URL, açar və ya `npm` lazım deyil.

## Quraşdırma

GitHub **Releases** bölməsindən sisteminizə uyğun faylı yükləyin:

### Kali / Ubuntu / Debian (`.deb`)

```bash
sudo apt install ~/Downloads/quite_*.deb
```

### Fedora (`.rpm`)

```bash
sudo dnf install ~/Downloads/quite-*.rpm
```

Quraşdırma bütün lazımi paketləri avtomatik yükləyir və **Quite**-ı proqramlar menyusuna əlavə edir.

## Açmaq

- **Tətbiqlər menyusundan** **Quite** seçin
- və ya terminalda `quite` yazın

## Silmək (Uninstall)

**Kali / Ubuntu / Debian:**
```bash
sudo apt remove quite
```

**Fedora:**
```bash
sudo dnf remove quite
```

*(Əvvəlki əl ilə quraşdırılmış fayllar qalıbsa:)*
```bash
rm -rf ~/quite ~/quite403 ~/.local/bin/quite ~/.local/bin/sessiz ~/.local/share/applications/quite.desktop ~/.local/share/applications/sessiz.desktop ~/Desktop/Quite.desktop ~/Desktop/Səssiz.desktop ~/.local/share/icons/hicolor/scalable/apps/quite.svg
```

---

## Layihə sahibi üçün (GitHub Release yaratmaq)

1. Supabase **SQL Editor**-da [`supabase/schema.sql`](supabase/schema.sql) faylını **Run** edin.
2. GitHub **Settings → Secrets and variables → Actions** bölməsində **Secrets** tabına əlavə edin:
   - `VITE_SUPABASE_URL` — Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` — Supabase **anon / publishable** public açar (*`secret` / `service_role` yazmayın*)
3. Yeni tag göndərin:

```bash
git tag v1.0.1
git push origin v1.0.1
```

GitHub Actions avtomatik olaraq `.deb` və `.rpm` paketlərini **Releases** bölməsinə yükləyəcək.
