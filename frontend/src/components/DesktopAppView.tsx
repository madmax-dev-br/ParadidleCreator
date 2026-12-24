import React from 'react';
import {
  CheckCircle2,
  Download,
  FolderSync,
  Laptop,
  ShieldCheck,
  Terminal,
  Usb,
} from 'lucide-react';

const RELEASES_URL = 'https://github.com/madmax-dev-br/paradiddle-studio/releases/latest';

export const DesktopAppView: React.FC = () => {
  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b]">
      <div className="max-w-5xl mx-auto px-5 py-9 space-y-8">
        {/* Hero */}
        <section className="space-y-3 pb-7 border-b border-white/[0.08]">
          <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-zinc-500">
            <Usb className="w-3.5 h-3.5 text-[#ff4d2e]" />
            Paradiddle Studio Desktop · Windows & macOS
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-zinc-100">
            Envie músicas para o Meta Quest 3 em 1 clique
          </h1>
          <p className="text-sm text-zinc-400 max-w-2xl leading-relaxed">
            Sem abrir terminal, sem procurar pastas escondidas. Plugue o seu Meta Quest 3 no cabo USB, escolha músicas da
            comunidade ou arraste um <code className="text-zinc-200">.zip</code> do Studio e o app instala direto em{' '}
            <code className="text-zinc-200">/sdcard/Paradiddle/Songs</code>.
          </p>
        </section>

        {/* Platform Download Cards */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              os: 'Windows',
              arch: 'Windows 10 / 11 (x64)',
              file: 'Paradiddle-Studio-Quest-Sync-win32-x64.zip',
              note: 'Baixa o ADB oficial automaticamente no 1º uso.',
            },
            {
              os: 'macOS Apple Silicon',
              arch: 'M1 · M2 · M3 · M4 · M5 (arm64)',
              file: 'Paradiddle-Studio-Quest-Sync-mac-arm64.zip',
              note: 'Nativo arm64 com detecção instantânea de USB.',
            },
            {
              os: 'macOS Intel',
              arch: 'Mac Intel (x64)',
              file: 'Paradiddle-Studio-Quest-Sync-mac-x64.zip',
              note: 'Compatível com macOS 12+.',
            },
          ].map((item) => (
            <div
              key={item.os}
              className="bg-[#111114] border border-white/[0.08] rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-zinc-100 font-semibold text-sm">
                  <Laptop className="w-4 h-4 text-zinc-400" />
                  {item.os}
                </div>
                <div className="text-xs font-mono text-zinc-400">{item.arch}</div>
                <p className="text-xs text-zinc-500 pt-1">{item.note}</p>
              </div>
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition"
              >
                <Download className="w-3.5 h-3.5" />
                Baixar Release
              </a>
            </div>
          ))}
        </section>

        {/* 3-Step Plug & Play Guide */}
        <section className="space-y-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Como configurar o Meta Quest 3 (leva 1 minuto)
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[
              {
                step: '01',
                title: 'Ative o Modo Desenvolvedor',
                body: 'No app Meta Horizon no celular, vá em Dispositivos → Meta Quest 3 → Configurações do Headset → Modo de Desenvolvedor e ative a chave.',
              },
              {
                step: '02',
                title: 'Plugue o cabo USB-C e aceite no visor',
                body: 'Conecte o Quest 3 ao PC/Mac. Coloque o headset e clique em "Permitir depuração USB (Sempre permitir neste computador)".',
              },
              {
                step: '03',
                title: 'Instale em 1 clique',
                body: 'O indicador no app fica verde ("Meta Quest 3 conectado"). Baixe da comunidade ou arraste seu .zip — vai direto para /sdcard/Paradiddle/Songs.',
              },
            ].map((s) => (
              <div
                key={s.step}
                className="bg-[#111114] border border-white/[0.07] rounded-xl p-4 space-y-2"
              >
                <span className="font-mono text-xs text-[#ff4d2e] font-semibold">{s.step}</span>
                <h3 className="text-sm font-semibold text-zinc-100">{s.title}</h3>
                <p className="text-xs text-zinc-400 leading-relaxed">{s.body}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Key Desktop Features */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-white/[0.07] text-xs text-zinc-400">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-zinc-200 shrink-0 mt-0.5" />
            <div>
              <b className="text-zinc-200">ADB automático integrado:</b> se o PC ou Mac não tiver Android Platform Tools, o app baixa do servidor oficial do Google com 1 clique.
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <FolderSync className="w-4 h-4 text-zinc-200 shrink-0 mt-0.5" />
            <div>
              <b className="text-zinc-200">Gerenciador do Quest 3:</b> veja todas as músicas já instaladas no headset e remova ou atualize quando quiser.
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-zinc-200 shrink-0 mt-0.5" />
            <div>
              <b className="text-zinc-200">Suporta PCVR também:</b> além de USB ADB no Quest 3, pode instalar direto em <code>Documents/Paradiddle/Songs</code>.
            </div>
          </div>
        </section>

        {/* Dev Quick Run */}
        <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-zinc-400">
            <Terminal className="w-4 h-4 text-zinc-300 shrink-0" />
            <span>Quer rodar o app desktop direto do código-fonte?</span>
          </div>
          <code className="text-[11px] font-mono bg-[#09090b] border border-white/[0.07] px-3 py-1.5 rounded text-zinc-200">
            cd desktop &amp;&amp; npm install &amp;&amp; npm start
          </code>
        </section>
      </div>
    </div>
  );
};
