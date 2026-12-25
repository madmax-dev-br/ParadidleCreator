import React, { useEffect, useState } from 'react';
import {
  Check,
  Download,
  FileArchive,
  FileJson,
  FileMusic,
  FileText,
  Loader2,
  X,
} from 'lucide-react';
import { DifficultyName, ProjectData } from '../types/paradiddle';
import {
  buildMidiBytesClient,
  buildRlrrJsonClient,
  buildZipBytesClient,
} from '../utils/browserEngine';
import { buildDrumMusicXml } from '../utils/drumNotation';
import { getProjectMedia } from '../utils/localMediaStore';
import { apiUrl } from '../utils/apiBase';
import {
  convertAudioToParadiddleOgg,
  ensureOggVorbisBlob,
} from '../utils/oggEncoder';
import {
  extractParadiddleCover,
  generateCoverDataUrl,
} from '../firebase/communityService';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: ProjectData;
  activeDifficulty: DifficultyName;
  backendOnline: boolean;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  project,
  activeDifficulty,
  backendOnline,
}) => {
  const [includeAllDiffs, setIncludeAllDiffs] = useState(true);
  const [includeAudio, setIncludeAudio] = useState(Boolean(project.stems?.song || project.stems?.drums));
  const [includeMidi, setIncludeMidi] = useState(true);
  const [includeSheetMusic, setIncludeSheetMusic] = useState(true);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  const hasStems = Boolean(project.stems?.song || project.stems?.drums);

  useEffect(() => {
    setIncludeAudio(hasStems);
  }, [project.project_id, hasStems]);

  if (!isOpen) return null;

  const isBlockedShowcaseDemo =
    project.project_id === 'demo_rock_anthem' ||
    project.project_id === 'demo_rock_groove' ||
    project.metadata.title.trim().toLowerCase() === 'studio rock showcase';
  if (isBlockedShowcaseDemo) return null;

  const saveBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDoneMsg(`Exportado: ${filename}`);
  };

  const triggerDownload = async (endpoint: string, fallbackName: string, key: 'zip' | 'rlrr' | 'midi') => {
    setDownloading(key);
    setDoneMsg(null);
    const isClientOnlyProject =
      !backendOnline ||
      project.source_type === 'demo' ||
      project.project_id.startsWith('community_') ||
      project.project_id.startsWith('local_') ||
      project.project_id.startsWith('browser_') ||
      project.project_id.startsWith('neural_web_') ||
      project.project_id.startsWith('demucs_web_') ||
      project.project_id.startsWith('recorded_') ||
      project.project_id.startsWith('zip_');
    try {
      // Static GitHub Pages / browser-transcribed / community export (bundles stored MP3/OGG/MIDI cleanly!)
      if (isClientOnlyProject) {
        const enc = new TextEncoder();
        if (key === 'rlrr') {
          const txt = buildRlrrJsonClient(project.metadata, project.events, project.bpm_events, activeDifficulty, false);
          saveBlob(new Blob([txt], { type: 'application/json' }), fallbackName);
        } else if (key === 'midi') {
          const mid = buildMidiBytesClient(project.metadata, project.events, project.bpm_events, activeDifficulty);
          saveBlob(new Blob([mid.buffer as ArrayBuffer], { type: 'audio/midi' }), fallbackName);
        } else {
          const folder = safeTitle;
          const extraFiles: Array<{ name: string; data: Uint8Array }> = [];
          let bundledSong: string | undefined;
          let bundledDrums: string | undefined;
          let bundledPreview: string | undefined;

          if (includeAudio && hasStems) {
            const localM = getProjectMedia(project.project_id);
            let rawSongBlob: Blob | null = localM?.songBlob ?? null;
            if (!rawSongBlob && project.stems?.song) {
              setStatusNote('Baixando áudio da faixa...');
              const r = await fetch(apiUrl(project.stems.song));
              if (r.ok) rawSongBlob = await r.blob();
            }

            let existingPreview: Blob | null = localM?.previewBlob ?? null;
            if (!existingPreview && project.stems?.preview) {
              const pr = await fetch(apiUrl(project.stems.preview));
              if (pr.ok) existingPreview = await pr.blob();
            }

            if (rawSongBlob) {
              const { songOgg, previewOgg } = await convertAudioToParadiddleOgg(
                rawSongBlob,
                (_pct, label) => setStatusNote(label),
                existingPreview,
              );
              bundledSong = 'song.ogg';
              bundledPreview = 'preview.ogg';
              extraFiles.push({
                name: `${folder}/song.ogg`,
                data: new Uint8Array(await songOgg.arrayBuffer()),
              });
              extraFiles.push({
                name: `${folder}/preview.ogg`,
                data: new Uint8Array(await previewOgg.arrayBuffer()),
              });
            }

            let rawDrumsBlob: Blob | null = localM?.drumsBlob ?? null;
            if (!rawDrumsBlob && project.stems?.drums) {
              const r = await fetch(apiUrl(project.stems.drums));
              if (r.ok) rawDrumsBlob = await r.blob();
            }
            if (rawDrumsBlob) {
              setStatusNote('Empacotando stem de bateria (drums.ogg)...');
              const drumsOgg = await ensureOggVorbisBlob(rawDrumsBlob);
              bundledDrums = 'drums.ogg';
              extraFiles.push({
                name: `${folder}/drums.ogg`,
                data: new Uint8Array(await drumsOgg.arrayBuffer()),
              });
            }
          }

          setStatusNote('Gerando capa e partituras .rlrr v0.7...');
          const localMediaRef = getProjectMedia(project.project_id);
          const autoCover =
            localMediaRef?.coverDataUrl ||
            generateCoverDataUrl(
              project.metadata.title,
              project.metadata.artist,
              project.metadata.bpm,
            );
          const coverEntry = await extractParadiddleCover(autoCover);
          if (coverEntry) {
            extraFiles.push({ name: `${folder}/${coverEntry.fileName}`, data: coverEntry.data });
          }

          const audioOpts = {
            songTrack: bundledSong,
            drumTrack: bundledDrums,
            previewTrack: bundledPreview,
            coverImagePath: coverEntry ? coverEntry.fileName : '',
          };

          const diffs: DifficultyName[] = includeAllDiffs
            ? ['Easy', 'Medium', 'Hard', 'Expert']
            : [activeDifficulty];
          const entries: Array<{ name: string; data: Uint8Array }> = diffs.map((d) => ({
            name: `${folder}/${folder}_${d}.rlrr`,
            data: enc.encode(buildRlrrJsonClient(project.metadata, project.events, project.bpm_events, d, audioOpts)),
          }));
          if (includeMidi) {
            entries.push({
              name: `${folder}/${folder}_drums.mid`,
              data: buildMidiBytesClient(project.metadata, project.events, project.bpm_events, activeDifficulty),
            });
          }
          if (includeSheetMusic) {
            entries.push({
              name: `${folder}/${folder}_${activeDifficulty}.musicxml`,
              data: enc.encode(buildDrumMusicXml(project.metadata, project.events, activeDifficulty)),
            });
          }
          entries.push(...extraFiles);
          const zipBytes = buildZipBytesClient(entries);
          saveBlob(new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' }), fallbackName);
        }
        return;
      }

      const res = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          metadata: project.metadata,
          events: project.events,
          bpm_events: project.bpm_events,
          difficulty: activeDifficulty,
          include_all_difficulties: includeAllDiffs,
          include_audio_stems: includeAudio && hasStems,
          include_midi: includeMidi,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition');
      const match = disp?.match(/filename="([^"]+)"/);
      saveBlob(blob, match ? match[1] : fallbackName);
    } catch (err) {
      setDoneMsg(`Erro: ${err instanceof Error ? err.message : 'falha'}`);
    } finally {
      setDownloading(null);
      setStatusNote(null);
    }
  };

  const safeTitle = (project.metadata.title || 'Paradiddle_Song').replace(/[^\w\-]+/g, '_');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg bg-[#111114] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Exportar para Paradiddle VR</h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">Schema oficial v0.7 · Meta Quest 2 / 3 / 3S &amp; PCVR</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="space-y-2 text-xs text-zinc-300">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeAllDiffs}
                onChange={(e) => setIncludeAllDiffs(e.target.checked)}
              />
              Incluir 4 dificuldades (Easy, Medium, Hard, Expert)
            </label>
            <label className={`flex items-center gap-2 cursor-pointer ${hasStems ? '' : 'text-zinc-600'}`}>
              <input
                type="checkbox"
                disabled={!hasStems}
                checked={includeAudio && hasStems}
                onChange={(e) => setIncludeAudio(e.target.checked)}
              />
              Incluir áudio oficial do Paradiddle (song.ogg + preview.ogg{project.stems?.drums ? ' + drums.ogg' : ''})
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeMidi}
                onChange={(e) => setIncludeMidi(e.target.checked)}
              />
              Incluir arquivo MIDI da bateria (.mid)
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeSheetMusic}
                onChange={(e) => setIncludeSheetMusic(e.target.checked)}
              />
              Incluir partitura de bateria (.musicxml — MuseScore / Guitar Pro)
            </label>
          </div>

          <button
            onClick={() =>
              triggerDownload(
                `/api/projects/${project.project_id}/export/zip`,
                `${safeTitle}_Paradiddle.zip`,
                'zip',
              )
            }
            disabled={downloading !== null}
            className="w-full flex items-center justify-between px-4 py-3 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 transition"
          >
            <div className="flex items-center gap-3 text-left">
              {downloading === 'zip' ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <FileArchive className="w-5 h-5" />
              )}
              <div>
                <div className="font-semibold text-xs">Baixar Pasta Completa Paradiddle (.zip)</div>
                <div className="text-[10px] text-zinc-600">
                  Extrair em Documents/Paradiddle/Songs ou /sdcard/Paradiddle/Songs
                </div>
              </div>
            </div>
            <Download className="w-4 h-4" />
          </button>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              onClick={() =>
                triggerDownload('/api/export/rlrr', `${safeTitle}_${activeDifficulty}.rlrr`, 'rlrr')
              }
              disabled={downloading !== null}
              className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-xs font-medium text-zinc-200 transition"
            >
              {downloading === 'rlrr' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileJson className="w-3.5 h-3.5" />}
              .rlrr ({activeDifficulty})
            </button>
            <button
              onClick={() =>
                triggerDownload('/api/export/midi', `${safeTitle}_${activeDifficulty}.mid`, 'midi')
              }
              disabled={downloading !== null}
              className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-xs font-medium text-zinc-200 transition"
            >
              {downloading === 'midi' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileMusic className="w-3.5 h-3.5" />}
              MIDI (.mid)
            </button>
            <button
              onClick={() => {
                const xml = buildDrumMusicXml(project.metadata, project.events, activeDifficulty);
                saveBlob(
                  new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml;charset=utf-8' }),
                  `${safeTitle}_${activeDifficulty}.musicxml`,
                );
              }}
              disabled={downloading !== null}
              className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-xs font-medium text-zinc-200 transition"
            >
              <FileText className="w-3.5 h-3.5" />
              Partitura (.musicxml)
            </button>
          </div>

          {statusNote && (
            <div className="flex items-center gap-2 rounded-md bg-[#09090b] border border-white/[0.08] px-3 py-2 text-[11px] text-zinc-300">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ff4d2e] shrink-0" />
              {statusNote}
            </div>
          )}

          {doneMsg && (
            <div className="flex items-center gap-2 rounded-md bg-white/[0.05] border border-white/[0.1] px-3 py-2 text-xs text-zinc-200">
              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              {doneMsg}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
