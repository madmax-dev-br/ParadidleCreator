import Busboy from 'busboy';
import type { Auth } from 'firebase-admin/auth';
import { FieldValue, Firestore, Timestamp } from 'firebase-admin/firestore';
import type { Storage } from 'firebase-admin/storage';
import { HttpsError, Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import { verifyApiKeyFromHeaders } from './apiKeys';
import {
  buildChartFromSections,
  decodeBase64Input,
  generateDefaultCoverPngDataUrl,
  isMidiBuffer,
  MAX_AUDIO_UPLOAD_BYTES,
  MAX_COVER_UPLOAD_BYTES,
  MAX_MIDI_UPLOAD_BYTES,
  normalizeCoverImageToDataUrl,
  parseRlrrJsonPayload,
  saveBufferToFirebaseStorage,
  transcodeAudioToParadiddleOgg,
} from './mediaProcessor';
import { assertCleanCommunityText, moderateCoverImage } from './moderation';
import {
  enforceRateLimits,
  getHashedClientIp,
  readWindowStatus,
} from './rateLimit';
import {
  CompactEvent,
  validateChartPayload,
  validateSongId,
  validateSongMetadata,
} from './validation';

const MCP_SERVER_NAME = 'paradiddle-studio';
const MCP_SERVER_VERSION = '1.0.0';
const MCP_PROTOCOL_VERSION = '2025-03-26';
const MCP_ENDPOINT_URL = 'https://southamerica-east1-paradiddle-studio.cloudfunctions.net/mcp';
const SITE_BASE_URL = 'https://madmax-dev-br.github.io/paradiddle-studio';

const MAX_SONGS_PER_USER = 50;
const MAX_VERSIONS_PER_SONG = 50;
const PUBLISH_COOLDOWN_MS = 30 * 1000;
const PUBLISH_HOURLY_LIMIT = 5;
const PUBLISH_DAILY_LIMIT = 10; // Hard cap: 10 uploads/day per account (Web + MCP combined)
const PUBLISH_IP_HOURLY_LIMIT = 10;
const UPDATE_COOLDOWN_MS = 10 * 1000;
const UPDATE_HOURLY_LIMIT = 30;
const DELETE_HOURLY_LIMIT = 20;
const MCP_BURST_LIMIT = 80;
const MEDIA_UPLOAD_WINDOW_MS = 10 * 60 * 1000;

interface McpDeps {
  db: Firestore;
  adminAuth: Auth;
  adminStorage: Storage;
  storageBucket: string;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const MCP_TOOLS = [
  {
    name: 'whoami',
    description:
      'Verifica a chave de API do Paradiddle Studio, retorna o usuário autenticado, cota de músicas (X/50), limites por hora/dia e URL de upload direto.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'list_my_songs',
    description:
      'Lista todas as músicas publicadas pela conta autenticada no Paradiddle Studio (com songId, versão atual, notas, áudio, estrelas e links).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Quantidade máxima de músicas a retornar (padrão 25).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_song',
    description:
      'Retorna os detalhes completos de uma música do Paradiddle Studio, incluindo histórico de versões (v1..vN), status de áudio (.ogg) e comentários recentes.',
    inputSchema: {
      type: 'object',
      required: ['songId'],
      properties: {
        songId: { type: 'string', description: 'ID da música no Paradiddle Studio.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_song',
    description:
      'Cria e publica uma nova música (v1) na comunidade do Paradiddle Studio. Aceita a partitura por `sections` (step-sequencer fácil para criar grooves), `events` (notas com timestamp) ou `rlrrJson` (JSON oficial Paradiddle), além de capa (`coverBase64`) e áudio MP3/OGG/WAV (`audioBase64` convertido automaticamente para song.ogg + preview.ogg oficial do Paradiddle VR) ou `expectMediaUpload: true` para subir MP3 grande via HTTP upload.',
    inputSchema: {
      type: 'object',
      required: ['title', 'artist'],
      properties: {
        title: { type: 'string', description: 'Título da música (sem palavrões ou links).' },
        artist: { type: 'string', description: 'Artista ou banda.' },
        album: { type: 'string', description: 'Nome do álbum (opcional).' },
        genre: {
          type: 'string',
          enum: ['Rock', 'Metal', 'Pop', 'Funk', 'Jazz', 'Eletrônica', 'Indie', 'MPB / BR', 'Outros'],
          description: 'Gênero musical (padrão Rock).',
        },
        description: { type: 'string', description: 'Descrição / notas do charter (sem URLs ou palavrões).' },
        bpm: { type: 'number', minimum: 30, maximum: 320, description: 'BPM principal da música (padrão 120).' },
        difficulty: {
          type: 'string',
          enum: ['Easy', 'Medium', 'Hard', 'Expert'],
          description: 'Dificuldade principal (opcional).',
        },
        difficulties: {
          type: 'array',
          items: { type: 'string', enum: ['Easy', 'Medium', 'Hard', 'Expert'] },
          description: 'Níveis disponíveis na música (padrão: todos os 4 — Easy, Medium, Hard, Expert).',
        },
        complexity: { type: 'integer', minimum: 1, maximum: 5, description: 'Complexidade de 1 a 5 (padrão 3).' },
        youtubeUrl: { type: 'string', description: 'Link opcional do YouTube para sincronização.' },
        youtubeOffsetMs: { type: 'integer', description: 'Offset opcional em ms do YouTube.' },
        calibrationOffsetMs: { type: 'integer', description: 'Offset de calibração da partitura em ms.' },
        startOffsetSec: { type: 'number', description: 'Tempo inicial em segundos para `sections` (padrão 0).' },
        sections: {
          type: 'array',
          description:
            'Forma mais fácil de compor uma partitura: lista de seções com grid de passos (`X`=122 acento, `x`=104 normal, `o`=88 médio, `g`=54 ghost, `.`=pausa). Peças: kick, snare, hihat, hihat_open, tom1, tom2, floortom, crash15, crash17, ride17, ride20.',
          items: {
            type: 'object',
            required: ['pattern'],
            properties: {
              name: { type: 'string' },
              bars: { type: 'integer', minimum: 1, maximum: 64 },
              bpm: { type: 'number', minimum: 30, maximum: 320 },
              stepsPerBar: { type: 'integer', minimum: 4, maximum: 32 },
              pattern: {
                type: 'object',
                additionalProperties: { type: 'string' },
              },
            },
          },
        },
        events: {
          type: 'array',
          description: 'Lista explícita de batidas [{ t: segundos, i: peça, v: 1..127, l?: 0 }].',
          items: {
            type: 'object',
            required: ['t', 'i', 'v'],
            properties: {
              t: { type: 'number' },
              i: { type: 'string' },
              v: { type: 'integer' },
              l: { type: 'integer' },
            },
          },
        },
        rlrrJson: { type: 'string', description: 'Conteúdo JSON completo de um arquivo .rlrr do Paradiddle.' },
        coverBase64: {
          type: 'string',
          description: 'Imagem de capa em base64 ou data URL (PNG/JPG/WebP até 10 MB; redimensionada para 400x400 e verificada via Cloud Vision SafeSearch).',
        },
        audioBase64: {
          type: 'string',
          description: 'Áudio MP3/WAV/OGG em base64 (até 20 MB e 12 min; convertido automaticamente para song.ogg + preview.ogg 44.1 kHz estéreo do Paradiddle VR).',
        },
        audioFileName: { type: 'string', description: 'Nome do arquivo de áudio (ex: "minha_musica.mp3").' },
        drumsBase64: { type: 'string', description: 'Stem opcional de bateria isolada em base64 (convertido para drums.ogg).' },
        midiBase64: { type: 'string', description: 'Arquivo MIDI (.mid) original opcional em base64 (até 1 MB).' },
        expectMediaUpload: {
          type: 'boolean',
          description: 'Se true, abre janela de 10 minutos para subir MP3/OGG/capa/MIDI grandes via `upload_song_media` ou POST /mcp/upload.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'upload_song_media',
    description:
      'Anexa áudio MP3/WAV/OGG (`slot="song"` ou `"drums"`), MIDI (`slot="midi"`) ou foto de capa (`slot="cover"`) a uma música sua. Se `dataBase64` for omitido, retorna a URL autenticada e o comando `curl` pronto para subir arquivos grandes diretamente do disco. Áudio só pode ser anexado durante a janela de 10 min após a criação (áudio é imutável em edições).',
    inputSchema: {
      type: 'object',
      required: ['songId', 'slot'],
      properties: {
        songId: { type: 'string', description: 'ID da música.' },
        slot: {
          type: 'string',
          enum: ['song', 'drums', 'midi', 'cover'],
          description: 'Tipo de mídia: song (MP3/OGG/WAV -> song.ogg + preview.ogg), drums, midi ou cover (PNG/JPG/WebP).',
        },
        dataBase64: {
          type: 'string',
          description: 'Conteúdo do arquivo em base64 (ou data URL). Se omitido, retorna URL/curl para upload direto de arquivo local.',
        },
        fileName: { type: 'string', description: 'Nome original do arquivo (ex: "faixa.mp3", "capa.jpg").' },
        changelog: { type: 'string', description: 'Resumo opcional da alteração (usado ao trocar capa fora da janela inicial).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'update_song',
    description:
      'Cria uma nova versão (v{N+1}) de uma música sua, atualizando partitura (`events`, `sections` ou `rlrrJson`), capa (`coverBase64`) e/ou detalhes. O áudio original (.ogg) permanece imutável e protegido.',
    inputSchema: {
      type: 'object',
      required: ['songId'],
      properties: {
        songId: { type: 'string' },
        changelog: { type: 'string', description: 'O que mudou nesta versão.' },
        title: { type: 'string' },
        artist: { type: 'string' },
        album: { type: 'string' },
        genre: {
          type: 'string',
          enum: ['Rock', 'Metal', 'Pop', 'Funk', 'Jazz', 'Eletrônica', 'Indie', 'MPB / BR', 'Outros'],
        },
        description: { type: 'string' },
        bpm: { type: 'number', minimum: 30, maximum: 320 },
        difficulty: { type: 'string', enum: ['Easy', 'Medium', 'Hard', 'Expert'] },
        difficulties: {
          type: 'array',
          items: { type: 'string', enum: ['Easy', 'Medium', 'Hard', 'Expert'] },
        },
        complexity: { type: 'integer', minimum: 1, maximum: 5 },
        youtubeUrl: { type: 'string' },
        youtubeOffsetMs: { type: 'integer' },
        calibrationOffsetMs: { type: 'integer' },
        coverBase64: { type: 'string', description: 'Nova capa em base64 (passa por Cloud Vision SafeSearch).' },
        sections: { type: 'array', items: { type: 'object' } },
        events: { type: 'array', items: { type: 'object' } },
        rlrrJson: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'restore_song_version',
    description:
      'Restaura uma versão anterior (v1..vN) de uma música sua, criando uma nova versão no topo do histórico (mantendo o áudio original intocado).',
    inputSchema: {
      type: 'object',
      required: ['songId', 'targetVersion'],
      properties: {
        songId: { type: 'string' },
        targetVersion: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_song',
    description:
      'Exclui permanentemente uma música publicada pela conta autenticada (remove metadados, partitura, histórico de versões, avaliações, comentários e arquivos de áudio no Storage).',
    inputSchema: {
      type: 'object',
      required: ['songId'],
      properties: {
        songId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
];

function setCorsHeaders(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, X-API-Key, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version',
  );
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
}

function resolveChartInput(args: Record<string, unknown>, fallbackBpm: number): {
  events: CompactEvent[];
  bpmEvents: Array<{ time: number; bpm: number }>;
  inferredDuration: number;
  inferredTitle?: string;
  inferredArtist?: string;
  inferredBpm?: number;
} {
  if (typeof args.rlrrJson === 'string' && args.rlrrJson.trim()) {
    const parsed = parseRlrrJsonPayload(args.rlrrJson);
    const lastT = parsed.events[parsed.events.length - 1]?.t || 10;
    return {
      events: parsed.events,
      bpmEvents: parsed.bpmEvents,
      inferredDuration: Math.max(parsed.duration || 0, lastT + 1.5),
      inferredTitle: parsed.title,
      inferredArtist: parsed.artist,
      inferredBpm: parsed.bpm,
    };
  }
  if (Array.isArray(args.sections) && args.sections.length > 0) {
    const built = buildChartFromSections(
      args.sections,
      fallbackBpm,
      Number(args.startOffsetSec || 0),
    );
    return {
      events: built.events,
      bpmEvents: built.bpmEvents,
      inferredDuration: built.duration,
    };
  }
  if (Array.isArray(args.events) && args.events.length > 0) {
    const chart = validateChartPayload(
      args.events,
      args.bpmEvents,
      args.calibrationOffsetMs ?? 0,
      fallbackBpm,
    );
    const lastT = chart.events[chart.events.length - 1]?.t || 10;
    return {
      events: chart.events,
      bpmEvents: chart.bpmEvents,
      inferredDuration: lastT + 1.5,
    };
  }
  throw new HttpsError(
    'invalid-argument',
    'Informe a partitura usando `sections` (step-sequencer), `events` (lista de notas) ou `rlrrJson`.',
  );
}

async function resolveAuthorProfile(
  adminAuth: Auth,
  uid: string,
): Promise<{ authorName: string; authorPhoto: string }> {
  try {
    const u = await adminAuth.getUser(uid);
    const authorName = (u.displayName || u.email?.split('@')[0] || 'Charter').slice(0, 80);
    const authorPhoto = (u.photoURL || '').slice(0, 500);
    return { authorName, authorPhoto };
  } catch {
    return { authorName: 'Charter', authorPhoto: '' };
  }
}

/**
 * Shared media attachment routine used by BOTH `upload_song_media` MCP tool
 * and `POST /mcp/upload` multipart/binary HTTP endpoint.
 */
async function attachMediaBufferToSong(
  deps: McpDeps,
  uid: string,
  songId: string,
  slot: 'song' | 'drums' | 'midi' | 'cover',
  buffer: Buffer,
  fileName: string,
  changelog?: string,
): Promise<Record<string, unknown>> {
  const { db, adminStorage, storageBucket } = deps;
  const cleanSongId = validateSongId(songId);
  const songRef = db.collection('songs').doc(cleanSongId);
  const songSnap = await songRef.get();
  if (!songSnap.exists) {
    throw new HttpsError('not-found', 'Música não encontrada.');
  }
  const songData = songSnap.data() as Record<string, unknown>;
  if (songData.authorUid !== uid) {
    throw new HttpsError('permission-denied', 'Você só pode enviar mídia para músicas publicadas por você.');
  }

  const uploadUntil = songData.mediaUploadUntil instanceof Timestamp
    ? songData.mediaUploadUntil.toMillis()
    : 0;
  const isCreationWindowOpen = uploadUntil > Date.now();

  if (slot === 'cover') {
    const normalizedCover = await normalizeCoverImageToDataUrl(buffer);
    await moderateCoverImage(normalizedCover);

    if (isCreationWindowOpen) {
      await songRef.update({
        coverDataUrl: normalizedCover,
        updatedAt: FieldValue.serverTimestamp(),
      });
      await songRef
        .collection('versions')
        .doc(`v${Math.max(1, Number(songData.version || 1))}`)
        .set({ coverDataUrl: normalizedCover }, { merge: true });
      return {
        ok: true,
        songId: cleanSongId,
        slot: 'cover',
        version: Math.max(1, Number(songData.version || 1)),
        message: 'Capa redimensionada (400x400 JPEG), aprovada pelo SafeSearch e aplicada.',
      };
    }

    // Outside creation window: changing cover bumps immutable song version!
    const safeChangelog = typeof changelog === 'string' && changelog.trim()
      ? changelog.trim().slice(0, 240)
      : 'Atualização da capa do álbum (MCP)';
    assertCleanCommunityText(safeChangelog, 'resumo da alteração');

    const chartSnap = await songRef.collection('chart').doc('main').get();
    const chartData = (chartSnap.exists ? chartSnap.data() : {}) as Record<string, unknown>;
    const currentVersion = Math.max(1, Math.round(Number(songData.version || 1)));
    if (currentVersion >= MAX_VERSIONS_PER_SONG) {
      throw new HttpsError('resource-exhausted', `Limite máximo de ${MAX_VERSIONS_PER_SONG} versões atingido.`);
    }
    const nextVersion = currentVersion + 1;
    const batch = db.batch();
    batch.update(songRef, {
      coverDataUrl: normalizedCover,
      version: nextVersion,
      updatedAt: FieldValue.serverTimestamp(),
    });
    batch.set(songRef.collection('versions').doc(`v${nextVersion}`), {
      version: nextVersion,
      changelog: safeChangelog,
      authorUid: uid,
      title: String(songData.title || 'Untitled'),
      artist: String(songData.artist || 'Unknown Artist'),
      album: String(songData.album || ''),
      genre: String(songData.genre || 'Rock'),
      description: String(songData.description || ''),
      coverDataUrl: normalizedCover,
      bpm: Number(songData.bpm || 120),
      duration: Number(songData.duration || 10),
      noteCount: Number(songData.noteCount || 0),
      difficulty: String(songData.difficulty || 'Expert'),
      complexity: Number(songData.complexity || 3),
      youtubeUrl: String(songData.youtubeUrl || ''),
      youtubeOffsetMs: Number(songData.youtubeOffsetMs || 0),
      pieceStats: songData.pieceStats || {},
      events: Array.isArray(chartData.events) ? chartData.events : [],
      bpmEvents: Array.isArray(chartData.bpmEvents) ? chartData.bpmEvents : [],
      calibrationOffsetMs: Number(chartData.calibrationOffsetMs || 0),
      createdAt: FieldValue.serverTimestamp(),
    });
    await batch.commit();

    return {
      ok: true,
      songId: cleanSongId,
      slot: 'cover',
      version: nextVersion,
      message: `Capa aprovada pelo SafeSearch e salva na versão v${nextVersion}.`,
    };
  }

  // Audio / MIDI slots are strictly immutable once the initial creation window expires
  if (!isCreationWindowOpen) {
    throw new HttpsError(
      'failed-precondition',
      'O áudio desta música está travado (imutável após a publicação). Apenas partitura, capa e detalhes podem ser editados em novas versões.',
    );
  }

  const bucket = adminStorage.bucket(storageBucket);
  const existingMedia = (songData.media && typeof songData.media === 'object'
    ? { ...(songData.media as Record<string, unknown>) }
    : {}) as Record<string, unknown>;

  if (slot === 'midi') {
    if (buffer.length > MAX_MIDI_UPLOAD_BYTES) {
      throw new HttpsError('invalid-argument', 'Arquivo MIDI excede o limite de 2 MB.');
    }
    if (!isMidiBuffer(buffer)) {
      throw new HttpsError('invalid-argument', 'Arquivo MIDI inválido (cabeçalho MThd ausente).');
    }
    const saved = await saveBufferToFirebaseStorage(
      bucket,
      `songs/${cleanSongId}/original.mid`,
      buffer,
      'audio/midi',
    );
    existingMedia.midiUrl = saved.downloadUrl;
    existingMedia.midiFileName = 'original.mid';
    existingMedia.midiSizeBytes = saved.sizeBytes;
    await songRef.update({
      media: existingMedia,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return {
      ok: true,
      songId: cleanSongId,
      slot: 'midi',
      media: existingMedia,
    };
  }

  // slot === 'song' or 'drums'
  const { songOgg, previewOgg, durationSec } = await transcodeAudioToParadiddleOgg(
    buffer,
    fileName || (slot === 'song' ? 'song.mp3' : 'drums.mp3'),
    slot === 'song',
  );

  if (slot === 'song') {
    const savedSong = await saveBufferToFirebaseStorage(
      bucket,
      `songs/${cleanSongId}/song.ogg`,
      songOgg,
      'audio/ogg',
    );
    existingMedia.songUrl = savedSong.downloadUrl;
    existingMedia.songFileName = 'song.ogg';
    existingMedia.songSizeBytes = savedSong.sizeBytes;

    if (previewOgg) {
      const savedPrev = await saveBufferToFirebaseStorage(
        bucket,
        `songs/${cleanSongId}/preview.ogg`,
        previewOgg,
        'audio/ogg',
      );
      existingMedia.previewUrl = savedPrev.downloadUrl;
      existingMedia.previewFileName = 'preview.ogg';
      existingMedia.previewSizeBytes = savedPrev.sizeBytes;
    }

    const updatePayload: Record<string, unknown> = {
      media: existingMedia,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (durationSec > Number(songData.duration || 0) && durationSec <= 3600) {
      updatePayload.duration = Number(durationSec.toFixed(2));
    }
    await songRef.update(updatePayload);

    return {
      ok: true,
      songId: cleanSongId,
      slot: 'song',
      convertedTo: 'Ogg Vorbis 44.1 kHz Stereo (Paradiddle VR)',
      songSizeBytes: savedSong.sizeBytes,
      hasPreviewOgg: Boolean(previewOgg),
      durationSec: Number(durationSec.toFixed(2)),
      media: existingMedia,
    };
  }

  // slot === 'drums'
  const savedDrums = await saveBufferToFirebaseStorage(
    bucket,
    `songs/${cleanSongId}/drums.ogg`,
    songOgg,
    'audio/ogg',
  );
  existingMedia.drumsUrl = savedDrums.downloadUrl;
  existingMedia.drumsFileName = 'drums.ogg';
  existingMedia.drumsSizeBytes = savedDrums.sizeBytes;
  await songRef.update({
    media: existingMedia,
    updatedAt: FieldValue.serverTimestamp(),
  });
  return {
    ok: true,
    songId: cleanSongId,
    slot: 'drums',
    drumsSizeBytes: savedDrums.sizeBytes,
    media: existingMedia,
  };
}

async function executeMcpTool(
  deps: McpDeps,
  uid: string,
  keyLabel: string,
  ipHash: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { db, adminAuth, adminStorage, storageBucket } = deps;

  await enforceRateLimits(db, [
    {
      bucketId: `mcp_u_5m_${uid}`,
      maxRequests: MCP_BURST_LIMIT,
      windowMs: 5 * 60 * 1000,
      actionLabel: 'usar o MCP',
    },
  ]);

  switch (toolName) {
    case 'whoami': {
      const [{ authorName }, countSnap, hourStat, dayStat] = await Promise.all([
        resolveAuthorProfile(adminAuth, uid),
        db.collection('songs').where('authorUid', '==', uid).count().get(),
        readWindowStatus(db, `pub_u_1h_${uid}`, PUBLISH_HOURLY_LIMIT, 60 * 60 * 1000, PUBLISH_COOLDOWN_MS),
        readWindowStatus(db, `pub_u_24h_${uid}`, PUBLISH_DAILY_LIMIT, 24 * 60 * 60 * 1000, 0),
      ]);
      return {
        authenticated: true,
        uid,
        displayName: authorName,
        apiKeyLabel: keyLabel,
        quota: {
          songsPublished: countSnap.data().count,
          maxSongs: MAX_SONGS_PER_USER,
          hourlyRemaining: hourStat.remaining,
          dailyRemaining: dayStat.remaining,
          nextPublishInSec: hourStat.retryAfterSec,
        },
        endpoints: {
          mcpUrl: MCP_ENDPOINT_URL,
          directUploadUrl: `${MCP_ENDPOINT_URL}/upload`,
          siteUrl: SITE_BASE_URL,
        },
      };
    }

    case 'list_my_songs': {
      const lim = Math.max(1, Math.min(50, Math.round(Number(args.limit || 25))));
      const snap = await db
        .collection('songs')
        .where('authorUid', '==', uid)
        .orderBy('createdAt', 'desc')
        .limit(lim)
        .get();

      const songs: Array<Record<string, unknown>> = [];
      snap.forEach((doc) => {
        const d = doc.data();
        const media = (d.media || {}) as Record<string, unknown>;
        songs.push({
          songId: doc.id,
          title: String(d.title || ''),
          artist: String(d.artist || ''),
          album: String(d.album || ''),
          genre: String(d.genre || 'Rock'),
          bpm: Number(d.bpm || 120),
          duration: Number(d.duration || 0),
          noteCount: Number(d.noteCount || 0),
          difficulty: String(d.difficulty || 'Expert'),
          version: Math.max(1, Number(d.version || 1)),
          downloads: Number(d.downloads || 0),
          ratingAvg: Number(d.ratingAvg || 0),
          ratingCount: Number(d.ratingCount || 0),
          commentCount: Number(d.commentCount || 0),
          hasAudioOgg: Boolean(media.songUrl),
          hasDrumsStem: Boolean(media.drumsUrl),
          hasMidi: Boolean(media.midiUrl),
          studioUrl: `${SITE_BASE_URL}/#/studio/${encodeURIComponent(doc.id)}`,
        });
      });
      return { count: songs.length, songs };
    }

    case 'get_song': {
      const songId = validateSongId(args.songId);
      const songRef = db.collection('songs').doc(songId);
      const [songSnap, versionsSnap, commentsSnap] = await Promise.all([
        songRef.get(),
        songRef.collection('versions').orderBy('version', 'desc').limit(20).get(),
        songRef.collection('comments').orderBy('createdAt', 'desc').limit(10).get(),
      ]);
      if (!songSnap.exists) {
        throw new HttpsError('not-found', 'Música não encontrada.');
      }
      const d = songSnap.data() as Record<string, unknown>;
      const versions = versionsSnap.docs.map((v) => {
        const vd = v.data();
        return {
          version: Number(vd.version || 1),
          changelog: String(vd.changelog || ''),
          noteCount: Number(vd.noteCount || 0),
          bpm: Number(vd.bpm || 120),
        };
      });
      const comments = commentsSnap.docs.map((c) => {
        const cd = c.data();
        return {
          id: c.id,
          authorName: String(cd.authorName || ''),
          text: String(cd.text || ''),
        };
      });
      return {
        songId,
        isOwner: d.authorUid === uid,
        title: d.title,
        artist: d.artist,
        album: d.album,
        genre: d.genre,
        description: d.description,
        bpm: d.bpm,
        duration: d.duration,
        noteCount: d.noteCount,
        difficulty: d.difficulty,
        complexity: d.complexity,
        version: Number(d.version || 1),
        downloads: Number(d.downloads || 0),
        ratingAvg: Number(d.ratingAvg || 0),
        ratingCount: Number(d.ratingCount || 0),
        commentCount: Number(d.commentCount || 0),
        media: d.media || {},
        studioUrl: `${SITE_BASE_URL}/#/studio/${encodeURIComponent(songId)}`,
        versions,
        recentComments: comments,
      };
    }

    case 'create_song': {
      const fallbackBpm = Number(args.bpm || 120);
      const chartInput = resolveChartInput(args, fallbackBpm);

      // Prepare cover image: normalize via ffmpeg if coverBase64 provided, else generate matte vinyl PNG
      let coverDataUrl: string;
      const hasCustomCover = typeof args.coverBase64 === 'string' && args.coverBase64.trim().length > 0;
      if (hasCustomCover) {
        const coverBuf = decodeBase64Input(String(args.coverBase64), MAX_COVER_UPLOAD_BYTES, 'coverBase64');
        coverDataUrl = await normalizeCoverImageToDataUrl(coverBuf);
      } else {
        coverDataUrl = generateDefaultCoverPngDataUrl(
          String(args.title || chartInput.inferredTitle || 'Paradiddle'),
        );
      }

      const meta = validateSongMetadata({
        title: args.title || chartInput.inferredTitle,
        artist: args.artist || chartInput.inferredArtist,
        album: args.album || '',
        genre: args.genre || 'Rock',
        description: args.description || '',
        coverDataUrl,
        bpm: args.bpm || chartInput.inferredBpm || 120,
        duration: args.duration || chartInput.inferredDuration,
        difficulty: args.difficulty || 'Expert',
        difficulties: args.difficulties,
        complexity: args.complexity || 3,
        youtubeUrl: args.youtubeUrl || '',
        youtubeOffsetMs: args.youtubeOffsetMs || 0,
        calibrationOffsetMs: args.calibrationOffsetMs || 0,
      });

      // Exact same moderation guardrails as the website (bilingual profanity + URL blocker + Cloud Vision SafeSearch)
      assertCleanCommunityText(meta.title, 'título');
      assertCleanCommunityText(meta.artist, 'artista');
      assertCleanCommunityText(meta.album, 'álbum');
      assertCleanCommunityText(meta.description, 'descrição');
      if (hasCustomCover) {
        await moderateCoverImage(meta.coverDataUrl);
      }

      const chart = validateChartPayload(
        chartInput.events,
        chartInput.bpmEvents,
        args.calibrationOffsetMs ?? 0,
        meta.bpm,
      );

      // Enforce per-user quota + rate limits
      const existingCountSnap = await db
        .collection('songs')
        .where('authorUid', '==', uid)
        .count()
        .get();
      if (existingCountSnap.data().count >= MAX_SONGS_PER_USER) {
        throw new HttpsError(
          'resource-exhausted',
          `Limite máximo de ${MAX_SONGS_PER_USER} músicas publicadas por conta atingido.`,
        );
      }

      await enforceRateLimits(db, [
        {
          bucketId: `pub_u_1h_${uid}`,
          maxRequests: PUBLISH_HOURLY_LIMIT,
          windowMs: 60 * 60 * 1000,
          cooldownMs: PUBLISH_COOLDOWN_MS,
          actionLabel: 'publicar outra música',
        },
        {
          bucketId: `pub_u_24h_${uid}`,
          maxRequests: PUBLISH_DAILY_LIMIT,
          windowMs: 24 * 60 * 60 * 1000,
          actionLabel: 'publicar mais músicas hoje',
        },
        {
          bucketId: `pub_ip_1h_${ipHash}`,
          maxRequests: PUBLISH_IP_HOURLY_LIMIT,
          windowMs: 60 * 60 * 1000,
          actionLabel: 'publicar músicas desta rede',
        },
      ]);

      const { authorName, authorPhoto } = await resolveAuthorProfile(adminAuth, uid);

      const hasInlineAudio = typeof args.audioBase64 === 'string' && args.audioBase64.trim().length > 0;
      const hasInlineDrums = typeof args.drumsBase64 === 'string' && args.drumsBase64.trim().length > 0;
      const hasInlineMidi = typeof args.midiBase64 === 'string' && args.midiBase64.trim().length > 0;
      const expectMediaUpload = Boolean(args.expectMediaUpload) || hasInlineAudio || hasInlineDrums || hasInlineMidi;

      const songRef = db.collection('songs').doc();
      const chartRef = songRef.collection('chart').doc('main');
      const v1Ref = songRef.collection('versions').doc('v1');
      const finalDuration = Math.max(meta.duration, Number((chart.lastNoteTime + 1).toFixed(2)));
      const mediaUploadUntil = expectMediaUpload
        ? Timestamp.fromMillis(Date.now() + MEDIA_UPLOAD_WINDOW_MS)
        : null;

      const batch = db.batch();
      batch.set(songRef, {
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        genre: meta.genre,
        description: meta.description,
        coverDataUrl: meta.coverDataUrl,
        bpm: meta.bpm,
        duration: finalDuration,
        noteCount: chart.noteCount,
        difficulty: meta.difficulty,
        difficulties: meta.difficulties,
        complexity: meta.complexity,
        youtubeUrl: meta.youtubeUrl,
        youtubeOffsetMs: meta.youtubeOffsetMs,
        authorUid: uid,
        authorName,
        authorPhoto,
        pieceStats: chart.pieceStats,
        downloads: 0,
        version: 1,
        ratingSum: 0,
        ratingCount: 0,
        ratingAvg: 0,
        commentCount: 0,
        media: {},
        mediaUploadUntil,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      batch.set(chartRef, {
        authorUid: uid,
        rlrrVersion: 0.7,
        events: chart.events,
        bpmEvents: chart.bpmEvents,
        calibrationOffsetMs: chart.calibrationOffsetMs,
        updatedAt: FieldValue.serverTimestamp(),
      });

      batch.set(v1Ref, {
        version: 1,
        changelog: 'Publicação inicial (via MCP)',
        authorUid: uid,
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        genre: meta.genre,
        description: meta.description,
        coverDataUrl: meta.coverDataUrl,
        bpm: meta.bpm,
        duration: finalDuration,
        noteCount: chart.noteCount,
        difficulty: meta.difficulty,
        difficulties: meta.difficulties,
        complexity: meta.complexity,
        youtubeUrl: meta.youtubeUrl,
        youtubeOffsetMs: meta.youtubeOffsetMs,
        pieceStats: chart.pieceStats,
        events: chart.events,
        bpmEvents: chart.bpmEvents,
        calibrationOffsetMs: chart.calibrationOffsetMs,
        createdAt: FieldValue.serverTimestamp(),
      });

      await batch.commit();

      // Process any inline base64 media attachments immediately!
      const attachedMedia: Record<string, unknown> = {};
      if (hasInlineAudio) {
        const audioBuf = decodeBase64Input(String(args.audioBase64), MAX_AUDIO_UPLOAD_BYTES, 'audioBase64');
        const res = await attachMediaBufferToSong(
          deps,
          uid,
          songRef.id,
          'song',
          audioBuf,
          String(args.audioFileName || 'song.mp3'),
        );
        attachedMedia.song = res;
      }
      if (hasInlineDrums) {
        const drumsBuf = decodeBase64Input(String(args.drumsBase64), MAX_AUDIO_UPLOAD_BYTES, 'drumsBase64');
        const res = await attachMediaBufferToSong(deps, uid, songRef.id, 'drums', drumsBuf, 'drums.mp3');
        attachedMedia.drums = res;
      }
      if (hasInlineMidi) {
        const midiBuf = decodeBase64Input(String(args.midiBase64), MAX_MIDI_UPLOAD_BYTES, 'midiBase64');
        const res = await attachMediaBufferToSong(deps, uid, songRef.id, 'midi', midiBuf, 'original.mid');
        attachedMedia.midi = res;
      }

      // Close upload window immediately if all expected inline media was already attached and user didn't explicitly ask for follow-up uploads
      if (!args.expectMediaUpload && (hasInlineAudio || hasInlineDrums || hasInlineMidi)) {
        await songRef.update({ mediaUploadUntil: null });
      }

      return {
        ok: true,
        songId: songRef.id,
        version: 1,
        noteCount: chart.noteCount,
        bpm: meta.bpm,
        duration: finalDuration,
        studioUrl: `${SITE_BASE_URL}/#/studio/${encodeURIComponent(songRef.id)}`,
        communityUrl: `${SITE_BASE_URL}/#/community`,
        attachedMedia: Object.keys(attachedMedia).length > 0 ? attachedMedia : undefined,
        ...(args.expectMediaUpload
          ? {
              mediaUploadWindowMinutes: 10,
              directUploadHints: {
                song: `curl -X POST -H "Authorization: Bearer <SUA_CHAVE_API>" -F "file=@musica.mp3" "${MCP_ENDPOINT_URL}/upload?songId=${songRef.id}&slot=song"`,
                cover: `curl -X POST -H "Authorization: Bearer <SUA_CHAVE_API>" -F "file=@capa.jpg" "${MCP_ENDPOINT_URL}/upload?songId=${songRef.id}&slot=cover"`,
                midi: `curl -X POST -H "Authorization: Bearer <SUA_CHAVE_API>" -F "file=@bateria.mid" "${MCP_ENDPOINT_URL}/upload?songId=${songRef.id}&slot=midi"`,
              },
            }
          : {}),
      };
    }

    case 'upload_song_media': {
      const songId = validateSongId(args.songId);
      const slot = String(args.slot || '') as 'song' | 'drums' | 'midi' | 'cover';
      if (!['song', 'drums', 'midi', 'cover'].includes(slot)) {
        throw new HttpsError('invalid-argument', 'slot deve ser "song", "drums", "midi" ou "cover".');
      }

      if (typeof args.dataBase64 !== 'string' || !args.dataBase64.trim()) {
        // Return direct HTTP upload endpoint instructions for large local files
        const uploadUrl = `${MCP_ENDPOINT_URL}/upload?songId=${encodeURIComponent(songId)}&slot=${slot}`;
        return {
          mode: 'direct_http_upload',
          songId,
          slot,
          uploadUrl,
          curlExample: `curl -X POST -H "Authorization: Bearer <SUA_CHAVE_API>" -F "file=@arquivo.${slot === 'cover' ? 'jpg' : slot === 'midi' ? 'mid' : 'mp3'}" "${uploadUrl}"`,
          note: 'Use o mesmo header Authorization: Bearer ps_live_... da sua chave de API. Áudios MP3/WAV são convertidos automaticamente para song.ogg + preview.ogg (44.1 kHz estéreo) e capas passam por SafeSearch.',
        };
      }

      const maxBytes =
        slot === 'cover'
          ? MAX_COVER_UPLOAD_BYTES
          : slot === 'midi'
            ? MAX_MIDI_UPLOAD_BYTES
            : MAX_AUDIO_UPLOAD_BYTES;
      const buf = decodeBase64Input(args.dataBase64, maxBytes, 'dataBase64');
      return attachMediaBufferToSong(
        deps,
        uid,
        songId,
        slot,
        buf,
        String(args.fileName || `${slot}.bin`),
        typeof args.changelog === 'string' ? args.changelog : undefined,
      );
    }

    case 'update_song': {
      const songId = validateSongId(args.songId);
      if ('media' in args || 'audioBase64' in args || 'drumsBase64' in args) {
        throw new HttpsError(
          'invalid-argument',
          'Não é permitido alterar o áudio da música em edições — apenas a partitura, capa e detalhes podem ser versionados.',
        );
      }

      const songRef = db.collection('songs').doc(songId);
      const chartRef = songRef.collection('chart').doc('main');
      const [songSnap, chartSnap] = await Promise.all([songRef.get(), chartRef.get()]);
      if (!songSnap.exists) {
        throw new HttpsError('not-found', 'Música não encontrada.');
      }
      const existing = songSnap.data() as Record<string, unknown>;
      if (existing.authorUid !== uid) {
        throw new HttpsError('permission-denied', 'Você só pode editar músicas publicadas por você.');
      }

      const currentVersion = Math.max(1, Math.round(Number(existing.version || 1)));
      if (currentVersion >= MAX_VERSIONS_PER_SONG) {
        throw new HttpsError('resource-exhausted', `Limite máximo de ${MAX_VERSIONS_PER_SONG} versões atingido.`);
      }

      await enforceRateLimits(db, [
        {
          bucketId: `upd_u_1h_${uid}`,
          maxRequests: UPDATE_HOURLY_LIMIT,
          windowMs: 60 * 60 * 1000,
          cooldownMs: UPDATE_COOLDOWN_MS,
          actionLabel: 'editar música',
        },
      ]);

      const changelog = typeof args.changelog === 'string' && args.changelog.trim()
        ? args.changelog.trim().slice(0, 240)
        : 'Atualização via MCP';
      assertCleanCommunityText(changelog, 'resumo da alteração');

      let coverDataUrl = String(existing.coverDataUrl || '');
      let coverChanged = false;
      if (typeof args.coverBase64 === 'string' && args.coverBase64.trim()) {
        const buf = decodeBase64Input(args.coverBase64, MAX_COVER_UPLOAD_BYTES, 'coverBase64');
        coverDataUrl = await normalizeCoverImageToDataUrl(buf);
        coverChanged = true;
      }

      const hasNewChart = Boolean(
        (typeof args.rlrrJson === 'string' && args.rlrrJson.trim()) ||
          (Array.isArray(args.sections) && args.sections.length > 0) ||
          (Array.isArray(args.events) && args.events.length > 0),
      );

      let nextEvents: CompactEvent[];
      let nextBpmEvents: Array<{ time: number; bpm: number }>;
      let nextNoteCount = Number(existing.noteCount || 0);
      let nextPieceStats = (existing.pieceStats as Record<string, number>) || {};
      let nextDuration = Number(args.duration ?? existing.duration ?? 10);
      let nextCalibrationOffsetMs = Math.max(
        -5000,
        Math.min(
          5000,
          Math.round(Number(args.calibrationOffsetMs ?? chartSnap.data()?.calibrationOffsetMs ?? 0)),
        ),
      );

      const nextBpm = Number(args.bpm ?? existing.bpm ?? 120);
      if (hasNewChart) {
        const resolved = resolveChartInput(args, nextBpm);
        const validatedChart = validateChartPayload(
          resolved.events,
          resolved.bpmEvents,
          nextCalibrationOffsetMs,
          nextBpm,
        );
        nextEvents = validatedChart.events;
        nextBpmEvents = validatedChart.bpmEvents;
        nextNoteCount = validatedChart.noteCount;
        nextPieceStats = validatedChart.pieceStats;
        nextCalibrationOffsetMs = validatedChart.calibrationOffsetMs;
        nextDuration = Math.max(nextDuration, Number((validatedChart.lastNoteTime + 1).toFixed(2)));
      } else {
        const curChart = (chartSnap.exists ? chartSnap.data() : {}) as Record<string, unknown>;
        nextEvents = Array.isArray(curChart.events) ? (curChart.events as CompactEvent[]) : [];
        nextBpmEvents = Array.isArray(curChart.bpmEvents)
          ? (curChart.bpmEvents as Array<{ time: number; bpm: number }>)
          : [{ time: 0, bpm: nextBpm }];
      }

      const mergedMeta = validateSongMetadata({
        title: args.title ?? existing.title,
        artist: args.artist ?? existing.artist,
        album: args.album ?? existing.album ?? '',
        genre: args.genre ?? existing.genre ?? 'Rock',
        description: args.description ?? existing.description ?? '',
        coverDataUrl,
        bpm: nextBpm,
        duration: nextDuration,
        difficulty: args.difficulty ?? existing.difficulty ?? 'Expert',
        difficulties: args.difficulties ?? existing.difficulties,
        complexity: args.complexity ?? existing.complexity ?? 3,
        youtubeUrl: args.youtubeUrl ?? existing.youtubeUrl ?? '',
        youtubeOffsetMs: args.youtubeOffsetMs ?? existing.youtubeOffsetMs ?? 0,
      });

      assertCleanCommunityText(mergedMeta.title, 'título');
      assertCleanCommunityText(mergedMeta.artist, 'artista');
      assertCleanCommunityText(mergedMeta.album, 'álbum');
      assertCleanCommunityText(mergedMeta.description, 'descrição');
      if (coverChanged) {
        await moderateCoverImage(mergedMeta.coverDataUrl);
      }

      const nextVersion = currentVersion + 1;
      const batch = db.batch();
      batch.update(songRef, {
        title: mergedMeta.title,
        artist: mergedMeta.artist,
        album: mergedMeta.album,
        genre: mergedMeta.genre,
        description: mergedMeta.description,
        coverDataUrl: mergedMeta.coverDataUrl,
        bpm: mergedMeta.bpm,
        duration: mergedMeta.duration,
        noteCount: nextNoteCount,
        difficulty: mergedMeta.difficulty,
        difficulties: mergedMeta.difficulties,
        complexity: mergedMeta.complexity,
        youtubeUrl: mergedMeta.youtubeUrl,
        youtubeOffsetMs: mergedMeta.youtubeOffsetMs,
        pieceStats: nextPieceStats,
        version: nextVersion,
        updatedAt: FieldValue.serverTimestamp(),
      });
      batch.set(
        chartRef,
        {
          authorUid: uid,
          rlrrVersion: 0.7,
          events: nextEvents,
          bpmEvents: nextBpmEvents,
          calibrationOffsetMs: nextCalibrationOffsetMs,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      batch.set(songRef.collection('versions').doc(`v${nextVersion}`), {
        version: nextVersion,
        changelog,
        authorUid: uid,
        title: mergedMeta.title,
        artist: mergedMeta.artist,
        album: mergedMeta.album,
        genre: mergedMeta.genre,
        description: mergedMeta.description,
        coverDataUrl: mergedMeta.coverDataUrl,
        bpm: mergedMeta.bpm,
        duration: mergedMeta.duration,
        noteCount: nextNoteCount,
        difficulty: mergedMeta.difficulty,
        difficulties: mergedMeta.difficulties,
        complexity: mergedMeta.complexity,
        youtubeUrl: mergedMeta.youtubeUrl,
        youtubeOffsetMs: mergedMeta.youtubeOffsetMs,
        pieceStats: nextPieceStats,
        events: nextEvents,
        bpmEvents: nextBpmEvents,
        calibrationOffsetMs: nextCalibrationOffsetMs,
        createdAt: FieldValue.serverTimestamp(),
      });
      await batch.commit();

      return {
        ok: true,
        songId,
        version: nextVersion,
        noteCount: nextNoteCount,
        studioUrl: `${SITE_BASE_URL}/#/studio/${encodeURIComponent(songId)}`,
      };
    }

    case 'restore_song_version': {
      const songId = validateSongId(args.songId);
      const targetVersion = Math.round(Number(args.targetVersion));
      if (!Number.isFinite(targetVersion) || targetVersion < 1 || targetVersion > MAX_VERSIONS_PER_SONG) {
        throw new HttpsError('invalid-argument', 'Número de versão alvo inválido.');
      }
      const songRef = db.collection('songs').doc(songId);
      const [songSnap, targetSnap] = await Promise.all([
        songRef.get(),
        songRef.collection('versions').doc(`v${targetVersion}`).get(),
      ]);
      if (!songSnap.exists) throw new HttpsError('not-found', 'Música não encontrada.');
      if (!targetSnap.exists) throw new HttpsError('not-found', `Versão v${targetVersion} não encontrada.`);

      const existing = songSnap.data() as Record<string, unknown>;
      if (existing.authorUid !== uid) {
        throw new HttpsError('permission-denied', 'Você só pode restaurar versões das suas próprias músicas.');
      }

      const currentVersion = Math.max(1, Math.round(Number(existing.version || 1)));
      if (currentVersion >= MAX_VERSIONS_PER_SONG) {
        throw new HttpsError('resource-exhausted', `Limite máximo de ${MAX_VERSIONS_PER_SONG} versões atingido.`);
      }

      await enforceRateLimits(db, [
        {
          bucketId: `upd_u_1h_${uid}`,
          maxRequests: UPDATE_HOURLY_LIMIT,
          windowMs: 60 * 60 * 1000,
          cooldownMs: UPDATE_COOLDOWN_MS,
          actionLabel: 'restaurar versão',
        },
      ]);

      const snap = targetSnap.data() as Record<string, unknown>;
      const nextVersion = currentVersion + 1;
      const batch = db.batch();
      batch.update(songRef, {
        title: snap.title ?? existing.title,
        artist: snap.artist ?? existing.artist,
        album: snap.album ?? '',
        genre: snap.genre ?? 'Rock',
        description: snap.description ?? '',
        coverDataUrl: snap.coverDataUrl ?? existing.coverDataUrl,
        bpm: snap.bpm ?? existing.bpm,
        duration: snap.duration ?? existing.duration,
        noteCount: snap.noteCount ?? existing.noteCount,
        difficulty: snap.difficulty ?? existing.difficulty,
        complexity: snap.complexity ?? existing.complexity,
        youtubeUrl: snap.youtubeUrl ?? '',
        youtubeOffsetMs: snap.youtubeOffsetMs ?? 0,
        pieceStats: snap.pieceStats ?? {},
        version: nextVersion,
        updatedAt: FieldValue.serverTimestamp(),
      });
      batch.set(songRef.collection('chart').doc('main'), {
        authorUid: uid,
        rlrrVersion: 0.7,
        events: Array.isArray(snap.events) ? snap.events : [],
        bpmEvents: Array.isArray(snap.bpmEvents) ? snap.bpmEvents : [],
        calibrationOffsetMs: Number(snap.calibrationOffsetMs || 0),
        updatedAt: FieldValue.serverTimestamp(),
      });
      batch.set(songRef.collection('versions').doc(`v${nextVersion}`), {
        ...snap,
        version: nextVersion,
        changelog: `Restaurada a partir da v${targetVersion} (via MCP)`,
        createdAt: FieldValue.serverTimestamp(),
      });
      await batch.commit();

      return { ok: true, songId, version: nextVersion, restoredFrom: targetVersion };
    }

    case 'delete_song': {
      const songId = validateSongId(args.songId);
      const songRef = db.collection('songs').doc(songId);
      const snap = await songRef.get();
      if (!snap.exists) throw new HttpsError('not-found', 'Música não encontrada.');
      if (snap.data()?.authorUid !== uid) {
        throw new HttpsError('permission-denied', 'Você só pode excluir músicas publicadas por você.');
      }

      await enforceRateLimits(db, [
        {
          bucketId: `del_u_1h_${uid}`,
          maxRequests: DELETE_HOURLY_LIMIT,
          windowMs: 60 * 60 * 1000,
          actionLabel: 'excluir músicas',
        },
      ]);

      await db.recursiveDelete(songRef);
      try {
        await adminStorage.bucket(storageBucket).deleteFiles({ prefix: `songs/${songId}/` });
      } catch {
        // Best-effort storage cleanup
      }

      return { ok: true, songId, deleted: true };
    }

    default:
      throw new HttpsError('not-found', `Ferramenta MCP desconhecida: "${toolName}".`);
  }
}

/** Parse either multipart/form-data (via busboy) OR raw binary upload from req.rawBody */
function extractUploadedFile(
  req: Request,
  maxBytes: number,
): Promise<{ buffer: Buffer; fileName: string }> {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  const rawBody = req.rawBody;

  if (ct.includes('multipart/form-data')) {
    return new Promise((resolve, reject) => {
      if (!rawBody || !rawBody.length) {
        reject(new HttpsError('invalid-argument', 'Corpo multipart vazio.'));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      let fileName = 'upload.bin';
      let gotFile = false;
      let settled = false;

      const bb = Busboy({
        headers: req.headers,
        limits: { files: 1, fileSize: maxBytes },
      });

      bb.on('file', (_field, stream, info) => {
        gotFile = true;
        if (info?.filename) fileName = info.filename;
        stream.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            stream.resume();
            if (!settled) {
              settled = true;
              reject(
                new HttpsError(
                  'invalid-argument',
                  `Arquivo excede o limite máximo de ${Math.round(maxBytes / (1024 * 1024))} MB.`,
                ),
              );
            }
            return;
          }
          chunks.push(chunk);
        });
        stream.on('limit', () => {
          if (!settled) {
            settled = true;
            reject(
              new HttpsError(
                'invalid-argument',
                `Arquivo excede o limite máximo de ${Math.round(maxBytes / (1024 * 1024))} MB.`,
              ),
            );
          }
        });
      });

      bb.on('error', () => {
        if (!settled) {
          settled = true;
          reject(new HttpsError('invalid-argument', 'Falha ao ler upload multipart/form-data.'));
        }
      });

      bb.on('finish', () => {
        if (settled) return;
        settled = true;
        if (!gotFile || !chunks.length) {
          reject(new HttpsError('invalid-argument', 'Nenhum arquivo enviado no campo multipart `file`.'));
          return;
        }
        resolve({ buffer: Buffer.concat(chunks), fileName });
      });

      bb.end(rawBody);
    });
  }

  // Raw binary POST/PUT body
  if (!rawBody || !rawBody.length) {
    return Promise.reject(
      new HttpsError('invalid-argument', 'Envie o arquivo via multipart/form-data (`-F "file=@..."`) ou binário direto.'),
    );
  }
  if (rawBody.length > maxBytes) {
    return Promise.reject(
      new HttpsError(
        'invalid-argument',
        `Arquivo excede o limite máximo de ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      ),
    );
  }
  const qName = typeof req.query.fileName === 'string' ? req.query.fileName : 'upload.bin';
  return Promise.resolve({ buffer: rawBody, fileName: qName });
}

async function handleSingleJsonRpc(
  deps: McpDeps,
  uid: string,
  keyLabel: string,
  ipHash: string,
  msg: JsonRpcRequest,
): Promise<Record<string, unknown> | null> {
  const id = msg.id ?? null;
  const method = String(msg.method || '');
  const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;

  // JSON-RPC notifications have no id and expect no response object
  if (method.startsWith('notifications/')) {
    return null;
  }

  if (method === 'initialize') {
    const requestedVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : MCP_PROTOCOL_VERSION;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: MCP_SERVER_NAME,
          version: MCP_SERVER_VERSION,
        },
        instructions:
          'Paradiddle Studio MCP Server: crie, edite (com versionamento), anexe capa/MP3 (convertido automaticamente para song.ogg + preview.ogg do Paradiddle VR) e gerencie suas músicas de bateria na comunidade. Todas as publicações passam pelos guardrails de moderação de texto PT/EN, bloqueio de URLs e análise SafeSearch nas imagens.',
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }

  if (method === 'resources/list') {
    return { jsonrpc: '2.0', id, result: { resources: [] } };
  }

  if (method === 'prompts/list') {
    return { jsonrpc: '2.0', id, result: { prompts: [] } };
  }

  if (method === 'tools/call') {
    const toolName = String(params.name || '');
    const toolArgs = (params.arguments && typeof params.arguments === 'object'
      ? params.arguments
      : {}) as Record<string, unknown>;

    try {
      const result = await executeMcpTool(deps, uid, keyLabel, ipHash, toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result,
        },
      };
    } catch (err) {
      const message = err instanceof HttpsError
        ? err.message
        : err instanceof Error
          ? err.message
          : 'Erro interno ao executar ferramenta MCP.';
      const code = err instanceof HttpsError ? err.code : 'internal';
      const details = err instanceof HttpsError ? err.details : undefined;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({ error: message, code, ...(details ? { details } : {}) }, null, 2),
            },
          ],
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Método JSON-RPC não suportado: "${method}".`,
    },
  };
}

/**
 * Main Cloud Functions v2 HTTP handler for:
 *  - Streamable HTTP MCP JSON-RPC 2.0 (`POST /`)
 *  - Direct Authenticated Media Upload (`POST /upload?songId=...&slot=song|drums|midi|cover`)
 */
export async function handleMcpHttpRequest(
  deps: McpDeps,
  req: Request,
  res: Response,
): Promise<void> {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  const reqPath = (req.path || '/').replace(/\/+$/, '') || '/';

  // GET / -> per Streamable HTTP spec, return 405 on SSE requests; otherwise brief server info
  if (req.method === 'GET' && reqPath === '/') {
    const accept = String(req.headers.accept || '').toLowerCase();
    if (accept.includes('text/event-stream')) {
      res.status(405).json({
        error: 'Stateless Streamable HTTP MCP server: use POST with Authorization: Bearer ps_live_...',
      });
      return;
    }
    res.status(200).json({
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
      protocol: `MCP Streamable HTTP (${MCP_PROTOCOL_VERSION})`,
      authRequired: true,
      authHeader: 'Authorization: Bearer ps_live_<sua_chave>',
      generateApiKeyUrl: `${SITE_BASE_URL}/#/mcp`,
      uploadEndpoint: `${MCP_ENDPOINT_URL}/upload`,
      tools: MCP_TOOLS.map((t) => t.name),
    });
    return;
  }

  if (req.method === 'DELETE') {
    res.status(200).json({ ok: true });
    return;
  }

  // Strictly authenticate EVERY POST/PUT call via Paradiddle Studio API Key (`ps_live_...`)
  const verified = await verifyApiKeyFromHeaders(deps.db, req.headers);
  if (!verified) {
    res.status(401).json({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32001,
        message:
          'Chave de API ausente, inválida ou revogada. Faça login no Paradiddle Studio e gere uma chave em https://madmax-dev-br.github.io/paradiddle-studio/#/mcp.',
      },
    });
    return;
  }

  // Route 1: Direct authenticated binary / multipart media upload (`POST /upload` or `PUT /upload`)
  if (reqPath === '/upload' && (req.method === 'POST' || req.method === 'PUT')) {
    try {
      const songId = String(req.query.songId || '');
      const slot = String(req.query.slot || '') as 'song' | 'drums' | 'midi' | 'cover';
      const changelog = typeof req.query.changelog === 'string' ? req.query.changelog : undefined;
      if (!['song', 'drums', 'midi', 'cover'].includes(slot)) {
        throw new HttpsError('invalid-argument', 'Parâmetro ?slot= deve ser song, drums, midi ou cover.');
      }

      const maxBytes =
        slot === 'cover'
          ? MAX_COVER_UPLOAD_BYTES
          : slot === 'midi'
            ? MAX_MIDI_UPLOAD_BYTES
            : MAX_AUDIO_UPLOAD_BYTES;
      const { buffer, fileName } = await extractUploadedFile(req, maxBytes);
      const result = await attachMediaBufferToSong(
        deps,
        verified.uid,
        songId,
        slot,
        buffer,
        fileName,
        changelog,
      );
      res.status(200).json(result);
    } catch (err) {
      const status =
        err instanceof HttpsError
          ? err.code === 'permission-denied'
            ? 403
            : err.code === 'not-found'
              ? 404
              : err.code === 'resource-exhausted'
                ? 429
                : 400
          : 500;
      const message = err instanceof Error ? err.message : 'Erro no upload de mídia.';
      res.status(status).json({ ok: false, error: message });
    }
    return;
  }

  // Route 2: Streamable HTTP MCP JSON-RPC 2.0 (`POST /`)
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const body = req.body;
  if (!body || (typeof body !== 'object')) {
    res.status(400).json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Payload JSON-RPC inválido.' },
    });
    return;
  }

  const ipHash = getHashedClientIp(req);

  if (Array.isArray(body)) {
    if (body.length > 20) {
      res.status(400).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Lote JSON-RPC excede o máximo de 20 chamadas.' },
      });
      return;
    }
    const responses: Array<Record<string, unknown>> = [];
    for (const item of body) {
      const resp = await handleSingleJsonRpc(
        deps,
        verified.uid,
        verified.label,
        ipHash,
        item as JsonRpcRequest,
      );
      if (resp) responses.push(resp);
    }
    if (responses.length === 0) {
      res.status(202).send('');
      return;
    }
    res.status(200).json(responses);
    return;
  }

  const singleResp = await handleSingleJsonRpc(
    deps,
    verified.uid,
    verified.label,
    ipHash,
    body as JsonRpcRequest,
  );
  if (!singleResp) {
    res.status(202).send('');
    return;
  }
  res.status(200).json(singleResp);
}
