import React, { useEffect, useMemo, useState } from 'react';
import {
  Disc3,
  Download,
  FileAudio,
  Headphones,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Trash2,
  Usb,
  Youtube,
} from 'lucide-react';
import { User } from '../firebase/config';
import {
  CommunitySongMeta,
  deleteCommunitySong,
  extractFunctionError,
  extractParadiddleCover,
  incrementSongDownloads,
  listCommunitySongs,
  loadCommunitySongFull,
  SONG_GENRES,
} from '../firebase/communityService';
import {
  convertAudioToParadiddleOgg,
  ensureOggVorbisBlob,
  isOggVorbisBlob,
} from '../utils/oggEncoder';
import {
  buildMidiBytesClient,
  buildRlrrJsonClient,
  buildZipBytesClient,
} from '../utils/browserEngine';
import { DEMO_PROJECTS } from '../utils/demoCharts';
import { DifficultyName, ProjectData } from '../types/paradiddle';

interface CommunityViewProps {
  user: User | null;
  onOpenInStudio: (project: ProjectData, communityId?: string) => void;
  refreshToken: number;
}

type SortMode = 'recent' | 'downloads' | 'bpm';

export const CommunityView: React.FC<CommunityViewProps> = ({
  user,
  onOpenInStudio,
  refreshToken,
}) => {
  const [songs, setSongs] = useState<CommunitySongMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [genre, setGenre] = useState<string>('Todos');
  const [sortBy, setSortBy] = useState<SortMode>('recent');
  const [onlyMine, setOnlyMine] = useState(false);
  const [busyCardId, setBusyCardId] = useState<string | null>(null);

  const fetchSongs = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listCommunitySongs(80);
      setSongs(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar músicas da comunidade.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchSongs();
  }, [refreshToken]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return songs
      .filter((s) => {
        if (onlyMine && (!user || s.authorUid !== user.uid)) return false;
        if (genre !== 'Todos' && s.genre !== genre) return false;
        if (!q) return true;
        return (
          s.title.toLowerCase().includes(q) ||
          s.artist.toLowerCase().includes(q) ||
          s.album.toLowerCase().includes(q) ||
          s.authorName.toLowerCase().includes(q) ||
          s.genre.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'downloads') return b.downloads - a.downloads;
        if (sortBy === 'bpm') return b.bpm - a.bpm;
        return b.createdAtMs - a.createdAtMs;
      });
  }, [songs, search, genre, sortBy, onlyMine, user]);

  const handleOpenCommunitySong = async (song: CommunitySongMeta) => {
    setBusyCardId(song.id);
    try {
      const { project } = await loadCommunitySongFull(song.id);
      onOpenInStudio(project, song.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao abrir partitura.');
    } finally {
      setBusyCardId(null);
    }
  };

  const handleDownloadCommunityZip = async (song: CommunitySongMeta) => {
    setBusyCardId(song.id);
    try {
      const { project, meta } = await loadCommunitySongFull(song.id);
      const safeTitle = (song.title || 'Paradiddle_Song').replace(/[^\w\-]+/g, '_');
      const enc = new TextEncoder();

      // Fetch stored audio/MIDI from Firebase Storage & guarantee official Paradiddle Ogg Vorbis (.ogg + preview.ogg)
      const extraFiles: Array<{ name: string; data: Uint8Array }> = [];
      let bundledSongFile: string | undefined;
      let bundledDrumsFile: string | undefined;
      let bundledPreviewFile: string | undefined;

      let fetchedPreviewBlob: Blob | null = null;
      if (meta.media.previewUrl) {
        try {
          const pr = await fetch(meta.media.previewUrl);
          if (pr.ok) fetchedPreviewBlob = await pr.blob();
        } catch {
          // will synthesize preview.ogg below if song exists
        }
      }

      if (meta.media.songUrl) {
        try {
          const resp = await fetch(meta.media.songUrl);
          if (resp.ok) {
            const rawSongBlob = await resp.blob();
            if ((await isOggVorbisBlob(rawSongBlob)) && fetchedPreviewBlob && (await isOggVorbisBlob(fetchedPreviewBlob))) {
              bundledSongFile = 'song.ogg';
              bundledPreviewFile = 'preview.ogg';
              extraFiles.push({
                name: `${safeTitle}/song.ogg`,
                data: new Uint8Array(await rawSongBlob.arrayBuffer()),
              });
              extraFiles.push({
                name: `${safeTitle}/preview.ogg`,
                data: new Uint8Array(await fetchedPreviewBlob.arrayBuffer()),
              });
            } else {
              // Convert legacy MP3 or generate missing preview.ogg into official Paradiddle Ogg Vorbis!
              const { songOgg, previewOgg } = await convertAudioToParadiddleOgg(
                rawSongBlob,
                undefined,
                fetchedPreviewBlob,
              );
              bundledSongFile = 'song.ogg';
              bundledPreviewFile = 'preview.ogg';
              extraFiles.push({
                name: `${safeTitle}/song.ogg`,
                data: new Uint8Array(await songOgg.arrayBuffer()),
              });
              extraFiles.push({
                name: `${safeTitle}/preview.ogg`,
                data: new Uint8Array(await previewOgg.arrayBuffer()),
              });
            }
          }
        } catch {
          // fall back to chart-only if storage fetch fails
        }
      }
      if (meta.media.drumsUrl) {
        try {
          const resp = await fetch(meta.media.drumsUrl);
          if (resp.ok) {
            const drumsOgg = await ensureOggVorbisBlob(await resp.blob());
            bundledDrumsFile = 'drums.ogg';
            extraFiles.push({
              name: `${safeTitle}/drums.ogg`,
              data: new Uint8Array(await drumsOgg.arrayBuffer()),
            });
          }
        } catch {
          // non-fatal
        }
      }

      const coverEntry = await extractParadiddleCover(song.coverDataUrl);
      if (coverEntry) {
        extraFiles.push({ name: `${safeTitle}/${coverEntry.fileName}`, data: coverEntry.data });
      }

      const audioOpts = {
        songTrack: bundledSongFile,
        drumTrack: bundledDrumsFile,
        previewTrack: bundledPreviewFile,
        coverImagePath: coverEntry ? coverEntry.fileName : '',
      };

      const diffs: DifficultyName[] = ['Easy', 'Medium', 'Hard', 'Expert'];
      const entries: Array<{ name: string; data: Uint8Array }> = diffs.map((d) => ({
        name: `${safeTitle}/${safeTitle}_${d}.rlrr`,
        data: enc.encode(buildRlrrJsonClient(project.metadata, project.events, project.bpm_events, d, audioOpts)),
      }));

      let bundledOrigMidi = false;
      if (meta.media.midiUrl) {
        try {
          const resp = await fetch(meta.media.midiUrl);
          if (resp.ok) {
            extraFiles.push({
              name: `${safeTitle}/${safeTitle}_original.mid`,
              data: new Uint8Array(await resp.arrayBuffer()),
            });
            bundledOrigMidi = true;
          }
        } catch {
          // non-fatal
        }
      }
      if (!bundledOrigMidi) {
        entries.push({
          name: `${safeTitle}/${safeTitle}_drums.mid`,
          data: buildMidiBytesClient(project.metadata, project.events, project.bpm_events, 'Expert'),
        });
      }

      entries.push(...extraFiles);

      const zipBytes = buildZipBytesClient(entries);
      const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeTitle}_Paradiddle.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      void incrementSongDownloads(song.id).then((res) => {
        if (!res) return;
        setSongs((prev) =>
          prev.map((item) => (item.id === song.id ? { ...item, downloads: res.downloads } : item)),
        );
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar ZIP.');
    } finally {
      setBusyCardId(null);
    }
  };

  const handleSendToQuestApp = (songId: string) => {
    window.location.href = `paradiddle-studio://install?songId=${encodeURIComponent(songId)}`;
  };

  const handleDelete = async (song: CommunitySongMeta) => {
    if (!window.confirm(`Remover "${song.title}" da comunidade?`)) return;
    setBusyCardId(song.id);
    try {
      await deleteCommunitySong(song.id);
      setSongs((prev) => prev.filter((s) => s.id !== song.id));
    } catch (err) {
      setError(extractFunctionError(err, 'Erro ao excluir música.').message);
    } finally {
      setBusyCardId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b]">
      <div className="max-w-7xl mx-auto px-5 py-7 space-y-7">
        {/* Clean Editorial Header (no duplicate nav CTAs — global navbar already has Studio 3D, Publicar & App Quest 3) */}
        <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-white/[0.08]">
          <div className="space-y-1.5 max-w-2xl">
            <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-zinc-500">
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff4d2e]" />
              Comunidade Paradiddle Studio · Aberto para tocar & baixar sem conta
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-zinc-100">
              Partituras de bateria para Paradiddle VR
            </h1>
            <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
              Teste qualquer música ao vivo no emulador 3D, edite as notas no sequenciador, baixe o pacote{' '}
              <code className="text-zinc-300">.rlrr</code> ou envie direto por USB para o seu Meta Quest 3.
            </p>
          </div>

          <div className="flex items-center gap-4 text-[11px] font-mono text-zinc-500 shrink-0">
            <div>
              <span className="text-zinc-200 font-semibold">{songs.length}</span>{' '}
              {songs.length === 1 ? 'música' : 'músicas'}
            </div>
            <span className="text-zinc-700">·</span>
            <div>
              <span className="text-zinc-200 font-semibold">
                {songs.reduce((acc, s) => acc + (s.downloads || 0), 0)}
              </span>{' '}
              downloads
            </div>
          </div>
        </section>

        {/* Filter & Search Bar */}
        <section className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por música, banda, álbum ou criador..."
              className="w-full pl-9 pr-3 py-2 rounded-md bg-[#111114] border border-white/[0.09] text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/25 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 overflow-x-auto">
              {['Todos', ...SONG_GENRES.slice(0, 6)].map((g) => (
                <button
                  key={g}
                  onClick={() => setGenre(g)}
                  className={`px-2.5 py-1.5 rounded-md text-[11px] font-medium whitespace-nowrap transition ${
                    genre === g
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'bg-[#111114] border border-white/[0.07] text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortMode)}
              className="bg-[#111114] border border-white/[0.09] rounded-md px-2.5 py-1.5 text-[11px] text-zinc-300 focus:outline-none"
            >
              <option value="recent">Mais recentes</option>
              <option value="downloads">Mais baixadas</option>
              <option value="bpm">Maior BPM</option>
            </select>

            {user && (
              <button
                onClick={() => setOnlyMine((v) => !v)}
                className={`px-2.5 py-1.5 rounded-md text-[11px] font-medium border transition ${
                  onlyMine
                    ? 'bg-zinc-800 border-white/25 text-white'
                    : 'bg-[#111114] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Minhas
              </button>
            )}

            <button
              onClick={() => void fetchSongs()}
              className="p-1.5 rounded-md bg-[#111114] border border-white/[0.08] text-zinc-400 hover:text-white"
              title="Atualizar catálogo"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </section>

        {error && (
          <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-4 py-3 text-xs text-rose-300">
            {error}
          </div>
        )}

        {/* Community Songs Grid */}
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-zinc-500 gap-2">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-xs">Carregando músicas da comunidade...</span>
          </div>
        ) : filtered.length > 0 ? (
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filtered.map((song) => {
              const isOwner = Boolean(user && user.uid === song.authorUid);
              const isBusy = busyCardId === song.id;
              return (
                <article
                  key={song.id}
                  className="group bg-[#111114] border border-white/[0.08] hover:border-white/[0.18] rounded-xl overflow-hidden flex flex-col transition"
                >
                  {/* Square Album Cover with Hover Play Action */}
                  <div
                    onClick={() => void handleOpenCommunitySong(song)}
                    className="relative aspect-square bg-[#09090b] overflow-hidden cursor-pointer"
                  >
                    {song.coverDataUrl ? (
                      <img
                        src={song.coverDataUrl}
                        alt={song.title}
                        className="w-full h-full object-cover group-hover:scale-[1.03] transition duration-300"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-zinc-700">
                        <Disc3 className="w-12 h-12" />
                      </div>
                    )}

                    {/* Top badges */}
                    <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-1 pointer-events-none">
                      <span className="px-2 py-0.5 rounded bg-black/75 backdrop-blur-sm border border-white/10 text-[10px] font-medium text-zinc-200">
                        {song.genre}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-black/75 backdrop-blur-sm border border-white/10 text-[10px] font-mono text-zinc-200">
                        {Math.round(song.bpm)} BPM
                      </span>
                    </div>

                    {/* Hover Play Overlay */}
                    <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                      <div className="flex items-center gap-2 px-3.5 py-2 rounded-full bg-zinc-100 text-zinc-950 text-xs font-semibold shadow-xl">
                        {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                        Tocar no Studio 3D
                      </div>
                    </div>
                  </div>

                  {/* Card Details */}
                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-semibold text-zinc-100 truncate" title={song.title}>
                          {song.title}
                        </h3>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#18181c] border border-white/[0.07] text-zinc-300 shrink-0">
                          {song.difficulty}
                        </span>
                      </div>
                      <p className="text-xs text-zinc-400 truncate">
                        {song.artist}
                        {song.album ? <span className="text-zinc-600"> · {song.album}</span> : null}
                      </p>
                      <div className="flex items-center justify-between text-[10px] text-zinc-500 pt-1">
                        <span className="truncate">por {song.authorName}</span>
                        <span className="font-mono shrink-0 flex items-center gap-1.5">
                          {song.media?.songUrl && (
                            <span
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25"
                              title={song.media.drumsUrl ? 'Áudio + Stems no Storage' : 'Áudio MP3/OGG incluso'}
                            >
                              <FileAudio className="w-2.5 h-2.5" />
                              {song.media.drumsUrl ? 'Stems' : 'Áudio'}
                            </span>
                          )}
                          {song.media?.midiUrl && (
                            <span className="px-1 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25">
                              MIDI
                            </span>
                          )}
                          {song.youtubeUrl && <Youtube className="w-3 h-3 text-[#ff4d2e]" />}
                          <span>{song.noteCount} notas · {song.downloads} dl</span>
                        </span>
                      </div>
                    </div>

                    {/* Action Row */}
                    <div className="flex items-center gap-1.5 pt-2 border-t border-white/[0.06]">
                      <button
                        onClick={() => void handleOpenCommunitySong(song)}
                        disabled={isBusy}
                        className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-semibold transition"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        Studio
                      </button>
                      <button
                        onClick={() => void handleDownloadCommunityZip(song)}
                        disabled={isBusy}
                        className="flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-200 text-[11px] font-medium transition"
                        title="Baixar pacote .zip Paradiddle (sem login)"
                      >
                        <Download className="w-3 h-3" />
                        .zip
                      </button>
                      <button
                        onClick={() => handleSendToQuestApp(song.id)}
                        className="p-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-300 hover:text-white transition"
                        title="Enviar para o App Desktop (Meta Quest 3)"
                      >
                        <Usb className="w-3.5 h-3.5" />
                      </button>
                      {isOwner && (
                        <button
                          onClick={() => void handleDelete(song)}
                          disabled={isBusy}
                          className="p-1.5 rounded-md bg-[#18181c] hover:bg-rose-500/20 border border-white/[0.08] text-zinc-400 hover:text-rose-300 transition"
                          title="Excluir minha música"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        ) : (
          <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-8 text-center space-y-2.5">
            <Headphones className="w-7 h-7 text-zinc-500 mx-auto" />
            <h3 className="text-sm font-semibold text-zinc-200">
              {songs.length === 0
                ? 'Seja o primeiro a publicar uma música na comunidade!'
                : 'Nenhuma música encontrada com esse filtro.'}
            </h3>
            <p className="text-xs text-zinc-500 max-w-md mx-auto">
              {songs.length === 0
                ? 'Crie ou importe um MP3/MIDI no Studio 3D e publique pela barra superior — a partitura aparece aqui na hora.'
                : 'Tente limpar a busca ou escolher outro gênero musical.'}
            </p>
            {songs.length > 0 && (
              <div className="pt-1">
                <button
                  onClick={() => {
                    setSearch('');
                    setGenre('Todos');
                    setOnlyMine(false);
                  }}
                  className="px-3.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.09] text-zinc-200 text-xs font-medium transition"
                >
                  Limpar filtros
                </button>
              </div>
            )}
          </section>
        )}

        {/* Built-in Official Grooves Strip (always available offline/instant test) */}
        <section className="pt-4 border-t border-white/[0.07] space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Grooves de Treino Oficiais (Abertura Instantânea)
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {DEMO_PROJECTS.map((demo) => (
              <button
                key={demo.project_id}
                onClick={() => onOpenInStudio(structuredClone(demo))}
                className="flex items-center justify-between p-3.5 rounded-lg bg-[#111114] hover:bg-[#18181c] border border-white/[0.07] hover:border-white/[0.15] text-left transition"
              >
                <div className="min-w-0 pr-3">
                  <div className="text-xs font-semibold text-zinc-100 truncate">{demo.metadata.title}</div>
                  <div className="text-[11px] text-zinc-500 truncate mt-0.5">{demo.metadata.artist}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[11px] font-mono text-zinc-300">{demo.metadata.bpm} BPM</div>
                  <div className="text-[10px] font-mono text-zinc-500">{demo.events.length} notas</div>
                </div>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
