import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderSync,
  Laptop,
  RefreshCw,
  Usb,
  X,
} from 'lucide-react';
import { CommunitySongMeta } from '../firebase/communityService';

const RELEASES_URL = 'https://github.com/madmax-dev-br/paradiddle-studio/releases/latest';

interface QuestAppLaunchModalProps {
  song: CommunitySongMeta | null;
  onClose: () => void;
  onRetryOpen: (song: CommunitySongMeta) => void;
  onGoToDesktopPage: () => void;
  onDownloadZip: (song: CommunitySongMeta) => void;
}

function detectUserOsLabel(): string {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('mac')) return 'macOS (Apple Silicon / Intel)';
  if (ua.includes('win')) return 'Windows 10 / 11 (x64)';
  return 'Windows & macOS';
}

export const QuestAppLaunchModal: React.FC<QuestAppLaunchModalProps> = ({
  song,
  onClose,
  onRetryOpen,
  onGoToDesktopPage,
  onDownloadZip,
}) => {
  if (!song) return null;

  const osLabel = detectUserOsLabel();

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg bg-[#111114] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-white/[0.07]">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#ff4d2e]/15 border border-[#ff4d2e]/30 flex items-center justify-center text-[#ff6f55] shrink-0 mt-0.5">
              <Usb className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-100">
                App Desktop Quest 2 / 3 não encontrado
              </h2>
              <p className="text-[11px] text-zinc-400 mt-0.5 truncate">
                Não foi possível abrir <span className="text-zinc-200 font-medium">{song.title}</span> no app local.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] shrink-0"
            title="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-amber-200/90 leading-relaxed">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              O navegador tentou acionar o protocolo <code className="font-mono text-[11px] text-amber-100">paradiddle-studio://</code>,
              mas o aplicativo <b>Paradiddle Studio Quest Sync (Quest 2 / 3 / 3S)</b> parece não estar instalado neste computador.
            </span>
          </div>

          {/* What is the app? */}
          <div className="space-y-2.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              Para que serve o App Quest Sync?
            </div>
            <p className="text-xs text-zinc-300 leading-relaxed">
              É o aplicativo nativo em Rust (leve e gratuito, sem Electron) do <b>Paradiddle Studio</b> para <b>Windows e macOS</b> que envia
              partituras da comunidade direto para o seu <b>Meta Quest 2, Quest 3 ou Quest 3S</b> pelo cabo USB — sem terminal e sem precisar copiar pastas manualmente.
            </p>

            <div className="rounded-lg bg-[#09090b] border border-white/[0.07] p-3 space-y-2 text-xs text-zinc-400">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  <b className="text-zinc-200">Instalação em 1 clique:</b> baixa o pacote completo (partitura{' '}
                  <code className="text-zinc-300">.rlrr</code>, áudio <code className="text-zinc-300">song.ogg</code> e capa)
                  e copia direto para <code className="text-zinc-300">/sdcard/Paradiddle/Songs</code>.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <FolderSync className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  <b className="text-zinc-200">Plug &amp; Play com ADB automático:</b> basta ativar o Modo Desenvolvedor no
                  Quest 2 / 3 e plugar o cabo USB-C — o app baixa o ADB oficial do Google sozinho se precisar.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <Laptop className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  <b className="text-zinc-200">Também funciona no PCVR:</b> instala na pasta{' '}
                  <code className="text-zinc-300">Documents/Paradiddle/Songs</code> se preferir jogar no PC.
                </span>
              </div>
            </div>
          </div>

          {/* Primary Actions */}
          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            <a
              href={RELEASES_URL}
              target="_blank"
              rel="noreferrer"
              className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-[#ff4d2e] hover:bg-[#ff5e42] text-white text-xs font-semibold transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Baixar para {osLabel}</span>
              <ExternalLink className="w-3 h-3 opacity-80" />
            </a>
            <button
              type="button"
              onClick={() => {
                onClose();
                onGoToDesktopPage();
              }}
              className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition shrink-0"
            >
              Guia (App ou Manual)
            </button>
          </div>

          {/* Secondary Fallback Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-white/[0.07]">
            <button
              type="button"
              onClick={() => {
                onClose();
                onDownloadZip(song);
              }}
              className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-zinc-100 transition"
            >
              <Download className="w-3.5 h-3.5" />
              Prefiro baixar o .zip manualmente
            </button>
            <button
              type="button"
              onClick={() => onRetryOpen(song)}
              className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-zinc-100 transition"
            >
              <RefreshCw className="w-3 h-3" />
              Já instalei — tentar abrir novamente
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
