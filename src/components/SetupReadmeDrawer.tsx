import { useState } from 'react';
import { Check, Copy, Terminal, X } from 'lucide-react';

interface SetupReadmeDrawerProps {
  open: boolean;
  onClose: () => void;
}

const LINUX_QUICK_COMMANDS = `git clone https://github.com/PhoenixAze/quite403.git
cd quite403
bash install.sh`;

const LAUNCH_COMMANDS = `# Terminaldan masaüstü pəncərəsi kimi aç:
quite

# və ya Tətbiqlər menyusu / Desktop-dakı "Quite" ikonuna klikləyin.`;

const SUPABASE_STEPS = `1. https://supabase.com ünvanında yeni pulsuz layihə yaradın.
2. SQL Editor bölməsini açın və layihədəki supabase/schema.sql faylının bütün məzmununu icra edin.
3. Settings -> API bölməsindən "Project URL" və "anon public key" dəyərlərini .env faylına (və ya install.sh zamanı) yazın.
4. Qrupa qoşulan dostlarınız artıq URL və açar yazmır — sadəcə 10 rəqəmli qrup ID, nick və şifrə kifayətdir.`;

const SQL_SNIPPET = `-- supabase/schema.sql tam faylı layihənin kökündə yerləşir.
-- Hər 15 dəqiqədən bir vaxtı bitmiş mesaj və faylları silir:
select cron.schedule(
  'sessiz-24h-purge',
  '*/15 * * * *',
  'select public.sessiz_purge_expired();'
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
              Quite — Linux Quraşdırma və SQL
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
              Quite proqramında DM (şəxsi yazışma), qeydiyyat və lokal server yoxdur. Hər qrup 10 rəqəmli ID ilə yaradılır. Şifrədən PBKDF2 (120 000 dövr) ilə yalnız cihazın RAM yaddaşında saxlanılan AES-256-GCM açarı çıxarılır. Mesaj və fayllar şifrəli göndərilir və 24 saatdan sonra bazadan tamamilə silinir.
            </p>
          </section>

          <CopyBlock label="01. Linux / Kali quraşdırma" code={LINUX_QUICK_COMMANDS} />

          <CopyBlock label="02. Proqramı açmaq (localhost yoxdur)" code={LAUNCH_COMMANDS} />

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-[#eceff4]">03. Supabase layihəsi</h3>
            <p className="text-xs leading-relaxed text-[#a1a9b8] whitespace-pre-line">{SUPABASE_STEPS}</p>
          </section>

          <CopyBlock label="04. 24 saatlıq avtomatik silinmə" code={SQL_SNIPPET} />
        </div>
      </aside>
    </div>
  );
}
