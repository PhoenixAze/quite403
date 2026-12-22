import { useState } from 'react';
import { Check, Copy, Terminal, X } from 'lucide-react';

interface SetupReadmeDrawerProps {
  open: boolean;
  onClose: () => void;
}

const LINUX_QUICK_COMMANDS = `# 1. Asılılıqları quraşdırın (Ubuntu/Debian/Arch/Fedora)
npm install

# 2. Lokal E2E server + interfeys rejimi
npm run dev

# 3. İstehsalat (production) yığımı
npm run build
npm start`;

const SUPABASE_STEPS = `1. https://supabase.com ünvanında yeni pulsuz layihə yaradın.
2. SQL Editor bölməsini açın və layihədəki supabase/schema.sql faylını icra edin.
3. Settings -> API bölməsindən "Project URL" və "anon public key" dəyərlərini götürün.
4. Storage bölməsində "sessiz-files" bucket-nin yarandığını təsdiqləyin.
5. Database -> Extensions bölməsində pg_cron aktiv olduğuna əmin olun (24 saatlıq avtomatik silinmə üçün).`;

const DESKTOP_ENTRY = `[Desktop Entry]
Name=Səssiz
Comment=Anonim E2E Şifrələnmiş Qrup Mesajlaşması
Exec=/usr/local/bin/sessiz
Icon=network-wireless-encrypted
Terminal=false
Type=Application
Categories=Network;InstantMessaging;`;

const SQL_SNIPPET = `-- supabase/schema.sql tam faylı layihənin kökündə yerləşir.
-- Əsas 24 saatlıq avtomatik silinmə cron işi:
create extension if not exists pg_cron;

select cron.schedule(
  'sessiz-24h-purge',
  '*/15 * * * *',
  $$select public.sessiz_purge_expired();$$
);`;

function CopyBlock({ label, code }: { label: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard blocked
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[#eceff4]">{label}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 text-xs text-[#2f9e8f] hover:text-[#38b2a2] transition-colors whitespace-nowrap"
        >
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? 'Kopyalandı' : 'Kopyala'}
        </button>
      </div>
      <pre className="rounded-lg bg-[#0f1115] border border-[#262b35] p-3.5 text-xs font-mono text-[#d4dae4] overflow-x-auto leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function SetupReadmeDrawer({ open, onClose }: SetupReadmeDrawerProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/65"
      role="dialog"
      aria-modal="true"
      aria-labelledby="readme-drawer-title"
    >
      <div className="flex-1" onClick={onClose} aria-hidden="true" />
      <aside className="w-full max-w-xl bg-[#15181e] border-l border-[#262b35] h-full flex flex-col">
        <div className="h-16 px-6 border-b border-[#262b35] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5">
            <Terminal className="w-4 h-4 text-[#2f9e8f]" aria-hidden="true" />
            <h2 id="readme-drawer-title" className="text-base font-semibold text-[#eceff4]">
              Linux Quraşdırma və Supabase SQL
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Quraşdırma panelini bağla"
            className="p-2 rounded-lg text-[#a1a9b8] hover:text-[#eceff4] hover:bg-[#1c2028] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-[#eceff4]">Təhlükəsizlik modeli</h3>
            <p className="text-xs leading-relaxed text-[#a1a9b8]">
              Səssiz proqramında DM (şəxsi yazışma), qeydiyyat və ya istifadəçi kataloqu yoxdur. Hər qrup 10 rəqəmli ID ilə yaradılır. Şifrədən PBKDF2 (120 000 dövr) ilə yalnız brauzerdə/cihazda saxlanılan AES-256-GCM açarı çıxarılır. Mesajlar və fayllar şifrəli göndərilir və 24 saatdan sonra bazadan tamamilə silinir.
            </p>
          </section>

          <CopyBlock label="01. Linux terminalında işə salma" code={LINUX_QUICK_COMMANDS} />

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-[#eceff4]">02. Supabase serverinin qurulması</h3>
            <p className="text-xs leading-relaxed text-[#a1a9b8] whitespace-pre-line">{SUPABASE_STEPS}</p>
          </section>

          <CopyBlock label="03. 24 saatlıq avtomatik silinmə (supabase/schema.sql)" code={SQL_SNIPPET} />

          <CopyBlock label="04. Linux masaüstü menyusu (linux/sessiz.desktop)" code={DESKTOP_ENTRY} />

          <p className="text-xs text-[#768092] border-t border-[#262b35] pt-4">
            Tam addım-addım AppImage / DEB paketləmə təlimatı layihənin kök qovluğundakı{' '}
            <span className="font-mono text-[#a1a9b8]">README.md</span> və{' '}
            <span className="font-mono text-[#a1a9b8]">supabase/schema.sql</span> fayllarında toplanıb.
          </p>
        </div>
      </aside>
    </div>
  );
}
