import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Cable,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FolderArchive,
  FolderOpen,
  FolderSync,
  HardDriveDownload,
  Laptop,
  Maximize2,
  ShieldCheck,
  Usb,
  X,
} from 'lucide-react';

const RELEASES_URL = 'https://github.com/madmax-dev-br/paradiddle-studio/releases/latest';
const BASE_URL = import.meta.env.BASE_URL || './';

interface AppScreenshotItem {
  id: string;
  badge: string;
  title: string;
  description: string;
  src: string;
  alt: string;
}

const APP_SCREENSHOTS: AppScreenshotItem[] = [
  {
    id: 'community',
    badge: 'Comunidade · 1 clique',
    title: 'Catálogo ao vivo e envio USB automático',
    description:
      'Detecta o Meta Quest 2, Quest 3 ou Quest 3S assim que você pluga o cabo USB-C, exibe o catálogo da comunidade e envia partitura, áudio OGG e capa em 1 clique.',
    src: `${BASE_URL}screenshots/quest-sync-community.webp`,
    alt: 'Print do Paradiddle Studio Quest Sync na aba Comunidade com o headset conectado via USB',
  },
  {
    id: 'local',
    badge: 'Drag & Drop · USB ou PCVR',
    title: 'Arraste .zip, pasta ou .rlrr direto no app',
    description:
      'Exportou uma música do Studio 3D ou baixou um pacote .zip? Solte na área de envio para instalar no Meta Quest 2 / Quest 3 (USB) ou na pasta PCVR.',
    src: `${BASE_URL}screenshots/quest-sync-local.webp`,
    alt: 'Print da aba Enviar ZIP / Pasta no Paradiddle Studio Quest Sync',
  },
  {
    id: 'installed',
    badge: 'Headset Manager',
    title: 'Gerencie as músicas instaladas no Quest 2 / 3',
    description:
      'Liste todas as pastas dentro de /sdcard/Paradiddle/Songs em tempo real e remova faixas do headset sem precisar navegar por arquivos manualmente.',
    src: `${BASE_URL}screenshots/quest-sync-installed.webp`,
    alt: 'Print da aba Instaladas no Quest listando músicas em /sdcard/Paradiddle/Songs',
  },
];

type InstallMethod = 'app' | 'manual';

export const DesktopAppView: React.FC = () => {
  const [method, setMethod] = useState<InstallMethod>('app');
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [activeShotIdx, setActiveShotIdx] = useState<number>(0);
  const [lightboxOpen, setLightboxOpen] = useState<boolean>(false);

  const activeShot = APP_SCREENSHOTS[activeShotIdx] ?? APP_SCREENSHOTS[0];

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false);
      else if (e.key === 'ArrowRight') setActiveShotIdx((i) => (i + 1) % APP_SCREENSHOTS.length);
      else if (e.key === 'ArrowLeft') setActiveShotIdx((i) => (i - 1 + APP_SCREENSHOTS.length) % APP_SCREENSHOTS.length);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen]);

  const copyPath = (id: string, value: string) => {
    void navigator.clipboard.writeText(value);
    setCopiedPath(id);
    window.setTimeout(() => setCopiedPath((cur) => (cur === id ? null : cur)), 1800);
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b]">
      <div className="max-w-5xl mx-auto px-5 py-8 space-y-7">
        {/* Hero Header */}
        <section className="space-y-4 pb-6 border-b border-white/[0.08]">
          <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-zinc-500">
            <HardDriveDownload className="w-3.5 h-3.5 text-[#ff4d2e]" />
            Meta Quest 2, Quest 3, Quest 3S &amp; PCVR · Instalação de Músicas
          </div>
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-zinc-100">
                Como instalar músicas no Paradiddle
              </h1>
              <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                Compatível com <b>Meta Quest 2, Quest 3, Quest 3S e PCVR</b>. Envie em 1 clique usando o{' '}
                <b>App Desktop Quest Sync</b> ou faça a <b>instalação manual</b> copiando a pasta do{' '}
                <code className="text-zinc-200">.zip</code> pelo cabo USB.
              </p>
            </div>

            {/* Method Segmented Switcher */}
            <div className="inline-flex items-center bg-[#111114] border border-white/[0.09] rounded-lg p-1 shrink-0 self-start md:self-auto">
              <button
                type="button"
                onClick={() => setMethod('app')}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-semibold transition ${
                  method === 'app'
                    ? 'bg-zinc-100 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <Usb className="w-3.5 h-3.5" />
                Com App Quest 2 / 3
              </button>
              <button
                type="button"
                onClick={() => setMethod('manual')}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-semibold transition ${
                  method === 'manual'
                    ? 'bg-zinc-100 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <FolderArchive className="w-3.5 h-3.5" />
                Instalação Manual
              </button>
            </div>
          </div>
        </section>

        {method === 'app' ? (
          <div className="space-y-8">
            {/* Platform Download Cards */}
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Baixar Paradiddle Studio Quest Sync — Rust Nativo · Quest 2 / 3 / 3S (Gratuito)
                </h2>
                <span className="text-[11px] text-emerald-400 font-mono">100% Rust · ~5 MB · Zero Electron</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  {
                    os: 'Windows',
                    arch: 'Windows 10 / 11 (x64 · Nativo Rust)',
                    note: 'Executável nativo ultraleve (~5 MB). Baixa o ADB oficial automaticamente no 1º uso.',
                  },
                  {
                    os: 'macOS Apple Silicon',
                    arch: 'M1 · M2 · M3 · M4 · M5 (arm64 · Nativo Rust)',
                    note: 'Binário nativo arm64 (~5 MB) sem Electron, abertura instantânea e detecção USB.',
                  },
                  {
                    os: 'macOS Intel',
                    arch: 'Mac Intel (x64 · Nativo Rust)',
                    note: 'Binário nativo x64 (~5 MB) compatível com macOS 12+.',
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
              </div>

              {/* macOS Gatekeeper Quarantine Notice (Copyable 1-line unlock command) */}
              <div className="rounded-xl bg-[#111114] border border-amber-500/20 px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-zinc-400 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <b className="text-zinc-200">Usando macOS?</b> Como o app é open-source (sem notarização paga da Apple), o macOS pode exibir o aviso <i>&ldquo;está danificado&rdquo;</i> ao baixar do navegador. Arraste para <b>Aplicativos</b> e rode uma vez no Terminal:
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    copyPath('mac-xattr', 'xattr -cr "/Applications/Paradiddle Studio Quest Sync.app"')
                  }
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-[#09090b] hover:bg-[#18181c] border border-white/[0.1] font-mono text-[11px] text-zinc-200 shrink-0 self-start md:self-auto transition"
                  title="Copiar comando para liberar no macOS"
                >
                  {copiedPath === 'mac-xattr' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  )}
                  <span className="truncate max-w-[300px] sm:max-w-none">
                    xattr -cr &quot;/Applications/Paradiddle Studio Quest Sync.app&quot;
                  </span>
                </button>
              </div>
            </section>

            {/* App Screenshots & Features Showcase */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Veja o App Quest Sync (Quest 2 / 3 / 3S) por dentro
                </h2>
                <span className="text-[11px] text-zinc-500">
                  Clique nos recursos abaixo ou na imagem para ampliar
                </span>
              </div>

              {/* Main Featured Screenshot */}
              <div className="rounded-xl bg-[#111114] border border-white/[0.09] overflow-hidden shadow-2xl">
                <button
                  type="button"
                  onClick={() => setLightboxOpen(true)}
                  className="group relative block w-full bg-[#09090b] text-left focus:outline-none"
                  title="Clique para ampliar em tela cheia"
                >
                  <img
                    src={activeShot.src}
                    alt={activeShot.alt}
                    className="w-full h-auto block select-none"
                    loading="eager"
                  />
                  <span className="absolute top-3 right-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-black/75 border border-white/15 text-[11px] font-medium text-zinc-200 opacity-85 group-hover:opacity-100 transition">
                    <Maximize2 className="w-3 h-3" />
                    Ampliar
                  </span>
                </button>
                <div className="px-4 py-3 border-t border-white/[0.07] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#ff4d2e]/15 text-[#ff7961] border border-[#ff4d2e]/25">
                        {activeShot.badge}
                      </span>
                      <span className="text-xs font-semibold text-zinc-100 truncate">
                        {activeShot.title}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                      {activeShot.description}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                    <button
                      type="button"
                      onClick={() =>
                        setActiveShotIdx((i) => (i - 1 + APP_SCREENSHOTS.length) % APP_SCREENSHOTS.length)
                      }
                      className="p-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-300 transition"
                      title="Print anterior"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="text-[11px] font-mono tabular-nums text-zinc-500 px-1">
                      {activeShotIdx + 1}/{APP_SCREENSHOTS.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveShotIdx((i) => (i + 1) % APP_SCREENSHOTS.length)}
                      className="p-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-300 transition"
                      title="Próximo print"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* 3 Feature Selector Thumbnails */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                {APP_SCREENSHOTS.map((shot, idx) => {
                  const isActive = idx === activeShotIdx;
                  return (
                    <button
                      key={shot.id}
                      type="button"
                      onClick={() => setActiveShotIdx(idx)}
                      className={`text-left rounded-xl bg-[#111114] border overflow-hidden transition flex flex-col ${
                        isActive
                          ? 'border-[#ff4d2e]/70 ring-1 ring-[#ff4d2e]/25'
                          : 'border-white/[0.08] hover:border-white/25'
                      }`}
                    >
                      <div className="aspect-[16/9.4] w-full bg-[#09090b] overflow-hidden border-b border-white/[0.06]">
                        <img
                          src={shot.src}
                          alt={shot.alt}
                          className="w-full h-full object-cover object-top"
                          loading="lazy"
                        />
                      </div>
                      <div className="p-3.5 space-y-1 flex-1">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                          {shot.badge}
                        </div>
                        <div
                          className={`text-xs font-semibold ${
                            isActive ? 'text-zinc-100' : 'text-zinc-300'
                          }`}
                        >
                          {shot.title}
                        </div>
                        <p className="text-[11px] text-zinc-400 leading-relaxed line-clamp-2">
                          {shot.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 3-Step Plug & Play Guide */}
            <section className="space-y-4">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Como configurar o Meta Quest 2 / Quest 3 / 3S (leva 1 minuto)
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  {
                    step: '01',
                    title: 'Ative o Modo Desenvolvedor',
                    body: 'No app Meta Horizon no celular, vá em Dispositivos → seu Meta Quest 2 / 3 / 3S → Configurações do Headset → Modo de Desenvolvedor e ative a chave.',
                  },
                  {
                    step: '02',
                    title: 'Plugue o cabo USB-C e aceite no visor',
                    body: 'Conecte o Quest 2 ou Quest 3 ao PC/Mac. Coloque o headset e clique em "Permitir depuração USB (Sempre permitir neste computador)".',
                  },
                  {
                    step: '03',
                    title: 'Envie em 1 clique',
                    body: 'O indicador no app fica verde ("Meta Quest conectado"). Clique em "Quest 2 / 3" em qualquer música do site ou arraste um .zip direto no app.',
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
            <section className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-white/[0.07] text-xs text-zinc-400">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-zinc-200 shrink-0 mt-0.5" />
                <div>
                  <b className="text-zinc-200">ADB automático integrado:</b> se o PC ou Mac não tiver Android Platform
                  Tools, o app baixa do servidor oficial do Google automaticamente.
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <FolderSync className="w-4 h-4 text-zinc-200 shrink-0 mt-0.5" />
                <div>
                  <b className="text-zinc-200">Gerenciador do Quest 2 / 3:</b> veja todas as músicas já instaladas no
                  headset e remova ou atualize quando quiser.
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-zinc-200 shrink-0 mt-0.5" />
                <div>
                  <b className="text-zinc-200">Suporta PCVR também:</b> além de USB ADB no Meta Quest 2, 3 e 3S, instala direto em{' '}
                  <code>Documents/Paradiddle/Songs</code>.
                </div>
              </div>
            </section>
          </div>
        ) : (
          <div className="space-y-7">
            {/* Manual Guide: Meta Quest 3 (Standalone USB) */}
            <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-white/[0.07]">
                <div className="flex items-center gap-2.5">
                  <Cable className="w-4 h-4 text-[#ff4d2e]" />
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-100">
                      Meta Quest 2 / Quest 3 / Quest 3S (Standalone via Cabo USB-C)
                    </h2>
                    <p className="text-[11px] text-zinc-500">
                      Funciona igual no Quest 2, Quest 3 e Quest 3S — copie a pasta extraída diretamente para o headset.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => copyPath('quest', '/sdcard/Paradiddle/Songs')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#09090b] hover:bg-[#18181c] border border-white/[0.09] font-mono text-[11px] text-zinc-200 transition"
                >
                  {copiedPath === 'quest' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-zinc-400" />
                  )}
                  /Paradiddle/Songs
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {[
                  {
                    step: '01',
                    title: 'Baixe e extraia o arquivo .zip',
                    body: 'Clique em "Baixar .zip" em qualquer música da Comunidade (ou em "Exportar" no Studio 3D) e descompacte o arquivo. Você terá uma pasta com o nome da música contendo os .rlrr, song.ogg, preview.ogg e a capa.',
                  },
                  {
                    step: '02',
                    title: 'Plugue o Quest 2 / 3 e permita acesso aos arquivos',
                    body: 'Conecte o headset ao PC/Mac via cabo USB-C. Coloque o Quest e clique na notificação "USB detectado — clique para permitir acesso aos arquivos".',
                  },
                  {
                    step: '03',
                    title: 'Abra a pasta Paradiddle/Songs do headset',
                    body: 'No Windows: Explorador de Arquivos → Quest 2 / Quest 3 → Armazenamento interno compartilhado → Paradiddle → Songs. No Mac: use o OpenMTP (gratuito) ou SideQuest para abrir /Paradiddle/Songs.',
                  },
                  {
                    step: '04',
                    title: 'Cole a pasta extraída e abra o jogo',
                    body: 'Copie a pasta inteira da música para dentro de Songs (se a pasta Songs ainda não existir, crie uma com esse nome exato). Abra o Paradiddle no seu Quest 2 / 3 e a música já aparece em Songs!',
                  },
                ].map((s) => (
                  <div
                    key={s.step}
                    className="rounded-lg bg-[#09090b] border border-white/[0.07] p-4 space-y-1.5"
                  >
                    <span className="font-mono text-[11px] text-[#ff4d2e] font-semibold">PASSO {s.step}</span>
                    <h3 className="text-xs font-semibold text-zinc-100">{s.title}</h3>
                    <p className="text-xs text-zinc-400 leading-relaxed">{s.body}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* Manual Guide: PCVR (Steam / Meta Link) */}
            <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <FolderOpen className="w-4 h-4 text-zinc-300" />
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-100">
                      PCVR (SteamVR / Meta Link / Virtual Desktop)
                    </h2>
                    <p className="text-[11px] text-zinc-500">
                      Basta extrair o .zip dentro da pasta Documentos do Windows.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => copyPath('pcvr', 'Documents\\Paradiddle\\Songs')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#09090b] hover:bg-[#18181c] border border-white/[0.09] font-mono text-[11px] text-zinc-200 transition"
                >
                  {copiedPath === 'pcvr' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-zinc-400" />
                  )}
                  Documents\Paradiddle\Songs
                </button>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Extraia o <code className="text-zinc-200">.zip</code> baixado e mova a pasta da música para{' '}
                <code className="text-zinc-200">Documentos\Paradiddle\Songs\</code>. Na próxima vez que abrir o
                Paradiddle no PC (ou clicar em Refresh Songs no jogo), a música já estará pronta para tocar.
              </p>
            </section>

            {/* Expected Folder Structure + Common Mistakes */}
            <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-xl bg-[#111114] border border-white/[0.08] p-5 space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Estrutura correta da pasta
                </h3>
                <pre className="rounded-lg bg-[#09090b] border border-white/[0.07] p-3.5 text-[11px] font-mono text-zinc-300 overflow-x-auto leading-relaxed">
{`Paradiddle/
└── Songs/
    └── Lugar_Ao_Sol/
        ├── Lugar_Ao_Sol_Easy.rlrr
        ├── Lugar_Ao_Sol_Medium.rlrr
        ├── Lugar_Ao_Sol_Hard.rlrr
        ├── Lugar_Ao_Sol_Expert.rlrr
        ├── song.ogg
        ├── preview.ogg
        └── cover.jpg`}
                </pre>
              </div>

              <div className="rounded-xl bg-[#111114] border border-white/[0.08] p-5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300/90">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Dicas para evitar erros
                </div>
                <ul className="space-y-2.5 text-xs text-zinc-400 leading-relaxed">
                  <li>
                    • <b className="text-zinc-200">Sempre extraia o .zip:</b> o Paradiddle não lê arquivos{' '}
                    <code className="text-zinc-300">.zip</code> fechados — copie a pasta já descompactada.
                  </li>
                  <li>
                    • <b className="text-zinc-200">Evite pasta duplicada:</b> confira se não ficou{' '}
                    <code className="text-zinc-300">Songs/Musica/Musica/song.ogg</code>; os arquivos{' '}
                    <code className="text-zinc-300">.rlrr</code> e <code className="text-zinc-300">song.ogg</code>{' '}
                    devem ficar diretamente dentro da pasta da música.
                  </li>
                  <li>
                    • <b className="text-zinc-200">Não apareceu no Quest 2 / 3?</b> confira se o cabo USB é de dados (alguns
                    cabos só carregam) e se você clicou em <i>Permitir</i> dentro do visor.
                  </li>
                </ul>
              </div>
            </section>
          </div>
        )}
      </div>

      {/* Full-Screen Screenshot Lightbox */}
      {lightboxOpen && (
        <div
          className="fixed inset-0 z-[70] bg-black/88 backdrop-blur-sm flex items-center justify-center p-4 sm:p-8"
          onClick={() => setLightboxOpen(false)}
        >
          <div
            className="w-full max-w-5xl bg-[#111114] border border-white/[0.12] rounded-xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#ff4d2e]/15 text-[#ff7961] border border-[#ff4d2e]/25 shrink-0">
                  {activeShot.badge}
                </span>
                <span className="text-xs font-semibold text-zinc-100 truncate">
                  {activeShot.title}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setActiveShotIdx((i) => (i - 1 + APP_SCREENSHOTS.length) % APP_SCREENSHOTS.length)
                  }
                  className="p-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-200"
                  title="Print anterior"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-[11px] font-mono tabular-nums text-zinc-400 px-1">
                  {activeShotIdx + 1}/{APP_SCREENSHOTS.length}
                </span>
                <button
                  type="button"
                  onClick={() => setActiveShotIdx((i) => (i + 1) % APP_SCREENSHOTS.length)}
                  className="p-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-200"
                  title="Próximo print"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] ml-1"
                  title="Fechar (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="bg-[#09090b]">
              <img
                src={activeShot.src}
                alt={activeShot.alt}
                className="w-full h-auto max-h-[75vh] object-contain mx-auto"
              />
            </div>
            <div className="px-4 py-3 border-t border-white/[0.08] text-xs text-zinc-400">
              {activeShot.description}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
