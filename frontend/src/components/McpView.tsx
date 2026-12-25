import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  Plug,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import { User } from '../firebase/config';
import {
  createMcpApiKey,
  extractFunctionError,
  listMcpApiKeys,
  MCP_ENDPOINT_URL,
  McpApiKeySummary,
  revokeMcpApiKey,
} from '../firebase/communityService';

interface McpViewProps {
  user: User | null;
  onRequireAuth: (reason?: string) => void;
}

type ConfigTab = 'json' | 'claude' | 'curl';

const MCP_TOOLS_CATALOG = [
  {
    name: 'create_song',
    badge: 'Criar + Publicar',
    desc: 'Cria e publica uma música completa (v1) usando `sections` (step-sequencer), `events` ou `.rlrr`, aceitando capa (`coverBase64`) e áudio MP3/WAV/OGG (`audioBase64` convertido automaticamente para `song.ogg + preview.ogg`).',
  },
  {
    name: 'upload_song_media',
    badge: 'MP3 / Foto / MIDI',
    desc: 'Anexa áudio (`song` / `drums`), MIDI ou capa (`cover`) via base64 ou retorna URL + comando `curl` para arquivos locais até 20 MB.',
  },
  {
    name: 'update_song',
    badge: 'Nova Versão',
    desc: 'Atualiza partitura, detalhes e/ou capa gerando uma nova versão imutável (`v2, v3...`) mantendo o áudio original protegido.',
  },
  {
    name: 'restore_song_version',
    badge: 'Histórico',
    desc: 'Restaura qualquer versão anterior (`v1..vN`) de uma música sua para o topo do histórico.',
  },
  {
    name: 'list_my_songs',
    badge: 'Catálogo',
    desc: 'Lista todas as suas músicas publicadas com IDs, versões, status de áudio `.ogg`, estrelas e links diretos do Studio 3D.',
  },
  {
    name: 'get_song',
    badge: 'Inspecionar',
    desc: 'Consulta metadados completos, histórico de versões e comentários recentes de uma música.',
  },
  {
    name: 'whoami',
    badge: 'Conta & Cota',
    desc: 'Valida a chave de API e mostra usuário autenticado, cota de músicas (`X/50`) e limites disponíveis.',
  },
  {
    name: 'delete_song',
    badge: 'Gerenciar',
    desc: 'Remove permanentemente uma música sua (partitura, versões, comentários e arquivos no Storage).',
  },
];

function formatDatePt(ms: number | null): string {
  if (!ms) return 'Nunca usada';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

export const McpView: React.FC<McpViewProps> = ({ user, onRequireAuth }) => {
  const [keys, setKeys] = useState<McpApiKeySummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [configTab, setConfigTab] = useState<ConfigTab>('json');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const loadKeys = async () => {
    if (!user) {
      setKeys([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await listMcpApiKeys();
      setKeys(list);
    } catch (err) {
      setError(extractFunctionError(err, 'Erro ao carregar chaves de API.').message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadKeys();
  }, [user]);

  const copyText = (id: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1800);
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth('Entre na sua conta para gerar uma chave de API do MCP.');
      return;
    }
    setCreating(true);
    setError(null);
    setTestResult(null);
    try {
      const created = await createMcpApiKey(newLabel.trim() || 'Antigravity / MCP');
      setRevealedKey(created.rawKey);
      setKeys((prev) => [created.key, ...prev]);
      setNewLabel('');
    } catch (err) {
      setError(extractFunctionError(err, 'Não foi possível gerar a chave de API.').message);
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (item: McpApiKeySummary) => {
    if (!window.confirm(`Revogar a chave "${item.label}" (${item.keyPrefix})? Qualquer agente usando essa chave perderá acesso na hora.`)) {
      return;
    }
    setRevokingId(item.id);
    setError(null);
    try {
      await revokeMcpApiKey(item.id);
      setKeys((prev) => prev.filter((k) => k.id !== item.id));
    } catch (err) {
      setError(extractFunctionError(err, 'Erro ao revogar chave.').message);
    } finally {
      setRevokingId(null);
    }
  };

  const handleTestLiveMcp = async () => {
    if (!revealedKey) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch(MCP_ENDPOINT_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${revealedKey}`,
        },
        body: JSON.stringify([
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'web-test', version: '1.0' } },
          },
          { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
          { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami', arguments: {} } },
        ]),
      });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data)) {
        throw new Error(data?.error?.message || `HTTP ${res.status}`);
      }
      const toolsCount = data[1]?.result?.tools?.length ?? 0;
      const whoami = data[2]?.result?.structuredContent;
      setTestResult({
        ok: true,
        text: `Conexão MCP autenticada! Conta: ${whoami?.displayName || user?.email} · ${toolsCount} ferramentas ativas · Cota: ${whoami?.quota?.songsPublished ?? 0}/${whoami?.quota?.maxSongs ?? 50} músicas.`,
      });
      void loadKeys();
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : 'Falha ao conectar no servidor MCP.',
      });
    } finally {
      setTesting(false);
    }
  };

  if (!user) {
    return (
      <div className="flex-1 overflow-y-auto bg-[#09090b] flex items-center justify-center p-6">
        <div className="max-w-lg w-full rounded-xl bg-[#111114] border border-white/[0.08] p-7 text-center space-y-5">
          <div className="w-12 h-12 rounded-xl bg-[#ff4d2e]/15 border border-[#ff4d2e]/30 flex items-center justify-center mx-auto text-[#ff6f55]">
            <Plug className="w-5 h-5" />
          </div>
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
              <Lock className="w-3 h-3" />
              Somente para contas logadas · Chave de API pessoal
            </div>
            <h1 className="text-lg font-bold text-zinc-100">Paradiddle Studio MCP Server</h1>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Conecte o <b>Antigravity</b>, <b>Claude</b>, <b>Cursor</b>, <b>Windsurf</b> ou <b>Codex</b> diretamente à
              sua conta para compor partituras, anexar foto de capa e subir MP3s (convertidos automaticamente para{' '}
              <code className="text-zinc-300">song.ogg</code> do Paradiddle VR) em segundos — com todos os guardrails de
              moderação e versionamento ativos.
            </p>
          </div>
          <button
            onClick={() => onRequireAuth('Entre na sua conta para gerar sua chave de API e usar o MCP.')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition"
          >
            <LogIn className="w-3.5 h-3.5" />
            Entrar para gerar chave de API
          </button>
        </div>
      </div>
    );
  }

  const keyForSnippet = revealedKey || 'ps_live_SUA_CHAVE_API_AQUI';

  const mcpJsonSnippet = JSON.stringify(
    {
      mcpServers: {
        'paradiddle-studio': {
          url: MCP_ENDPOINT_URL,
          headers: {
            Authorization: `Bearer ${keyForSnippet}`,
          },
        },
      },
    },
    null,
    2,
  );

  const claudeCliSnippet = `claude mcp add --transport http paradiddle-studio ${MCP_ENDPOINT_URL} --header "Authorization: Bearer ${keyForSnippet}"`;

  const curlUploadSnippet = `# 1) Enviar MP3/WAV/OGG (convertido automaticamente para song.ogg + preview.ogg 44.1 kHz)\ncurl -X POST \\\n  -H "Authorization: Bearer ${keyForSnippet}" \\\n  -F "file=@minha_musica.mp3" \\\n  "${MCP_ENDPOINT_URL}/upload?songId=SEU_SONG_ID&slot=song"\n\n# 2) Enviar foto de capa (redimensionada 400x400 + SafeSearch IA)\ncurl -X POST \\\n  -H "Authorization: Bearer ${keyForSnippet}" \\\n  -F "file=@capa.jpg" \\\n  "${MCP_ENDPOINT_URL}/upload?songId=SEU_SONG_ID&slot=cover"`;

  const examplePrompt = `Use o MCP paradiddle-studio para criar uma música de rock em 124 BPM chamada "Noite de Garagem" do artista "Minha Banda", com 8 compassos de groove + virada nos tons usando sections, e depois suba meu arquivo local ./musica.mp3 e ./capa.jpg nela.`;

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b]">
      <div className="max-w-5xl mx-auto px-5 py-7 space-y-7">
        {/* Header */}
        <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-white/[0.08]">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-zinc-500">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              MCP Streamable HTTP · Autenticado por Chave de API
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-zinc-100">
              MCP &amp; Chaves de API
            </h1>
            <p className="text-xs text-zinc-400 max-w-2xl leading-relaxed">
              Gere uma chave pessoal (<code className="text-zinc-300">ps_live_...</code>) para criar e editar músicas
              versionadas, subir capa e enviar MP3 (convertido automaticamente para{' '}
              <code className="text-zinc-300">song.ogg + preview.ogg</code>) direto do seu agente de IA.
            </p>
          </div>
          <div className="text-[11px] font-mono text-zinc-500 shrink-0">
            <span className="text-zinc-100 font-semibold">{keys.length}</span>/5 chaves ativas
          </div>
        </section>

        {/* Section 1: API Keys Manager */}
        <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#ff4d2e]" />
              <h2 className="text-sm font-semibold text-zinc-100">Suas Chaves de API</h2>
            </div>
            <button
              onClick={() => void loadKeys()}
              className="p-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-zinc-400 hover:text-white"
              title="Atualizar chaves"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <form onSubmit={handleCreateKey} className="flex flex-col sm:flex-row gap-2">
            <input
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              maxLength={48}
              placeholder="Nome da chave (ex: Antigravity Mac, Claude Desktop, Cursor...)"
              className="flex-1 px-3 py-2 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/25 focus:outline-none"
            />
            <button
              type="submit"
              disabled={creating || keys.length >= 5}
              className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-[#ff4d2e] hover:bg-[#ff5e42] text-white text-xs font-semibold transition disabled:opacity-40 shrink-0"
            >
              {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Gerar chave de API
            </button>
          </form>

          {error && (
            <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* One-time reveal box for freshly created key */}
          {revealedKey && (
            <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 p-4 space-y-3">
              <div className="flex items-start gap-2 text-xs text-emerald-200">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  <b>Copie sua chave agora!</b> Por segurança, guardamos apenas o hash SHA-256 no servidor — ela não será
                  exibida novamente se você sair desta página.
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 bg-[#09090b] border border-white/[0.1] rounded-md p-2">
                <code className="flex-1 text-xs font-mono text-emerald-300 break-all px-1">
                  {revealedKey}
                </code>
                <button
                  type="button"
                  onClick={() => copyText('rawKey', revealedKey)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-semibold shrink-0"
                >
                  {copiedId === 'rawKey' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === 'rawKey' ? 'Copiada!' : 'Copiar chave'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleTestLiveMcp()}
                  disabled={testing}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#18181c] hover:bg-[#222228] border border-white/[0.12] text-zinc-100 text-[11px] font-medium shrink-0 disabled:opacity-45"
                >
                  {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plug className="w-3.5 h-3.5 text-emerald-400" />}
                  Testar conexão MCP
                </button>
              </div>
              {testResult && (
                <div
                  className={`text-xs flex items-center gap-2 ${
                    testResult.ok ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{testResult.text}</span>
                </div>
              )}
            </div>
          )}

          {/* Active Keys List */}
          {loading && keys.length === 0 ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-zinc-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              Carregando chaves...
            </div>
          ) : keys.length === 0 ? (
            <div className="rounded-lg bg-[#09090b] border border-white/[0.06] px-4 py-5 text-center text-xs text-zinc-500">
              Nenhuma chave de API ativa ainda. Crie uma chave acima para conectar o MCP.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06] rounded-lg bg-[#09090b] border border-white/[0.07] overflow-hidden">
              {keys.map((k) => (
                <div
                  key={k.id}
                  className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-zinc-100 truncate">{k.label}</span>
                      <code className="px-1.5 py-0.5 rounded bg-[#18181c] border border-white/[0.07] text-[10px] font-mono text-zinc-300">
                        {k.keyPrefix}
                      </code>
                    </div>
                    <div className="text-[10px] font-mono text-zinc-500 flex flex-wrap items-center gap-2">
                      <span>Criada: {formatDatePt(k.createdAtMs)}</span>
                      <span>·</span>
                      <span>Último uso: {formatDatePt(k.lastUsedAtMs)}</span>
                      <span>·</span>
                      <span>{k.usageCount} chamadas</span>
                    </div>
                  </div>
                  <button
                    onClick={() => void handleRevoke(k)}
                    disabled={revokingId === k.id}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-rose-500/20 border border-white/[0.08] text-[11px] text-zinc-400 hover:text-rose-300 transition disabled:opacity-40"
                  >
                    {revokingId === k.id ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Trash2 className="w-3 h-3" />
                    )}
                    Revogar
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500/80 shrink-0" />
            <span>
              As mesmas proteções do site valem no MCP: filtro de palavrões PT/EN, bloqueio de URLs, análise SafeSearch nas
              capas, áudio imutável em edições e limites por conta.
            </span>
          </div>
        </section>

        {/* Section 2: Ready-to-Paste Client Config */}
        <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-zinc-300" />
              <h2 className="text-sm font-semibold text-zinc-100">Conectar no seu Assistente de IA</h2>
            </div>

            <div className="flex items-center gap-1 bg-[#09090b] border border-white/[0.07] rounded-md p-0.5">
              {(
                [
                  ['json', 'Antigravity / Cursor / Claude'],
                  ['claude', 'Claude Code CLI'],
                  ['curl', 'Upload MP3 / Foto (cURL)'],
                ] as Array<[ConfigTab, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => setConfigTab(id)}
                  className={`px-2.5 py-1 rounded text-[11px] font-medium transition ${
                    configTab === id
                      ? 'bg-zinc-100 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="relative">
            <pre className="rounded-lg bg-[#09090b] border border-white/[0.08] p-4 text-[11px] font-mono text-zinc-200 overflow-x-auto leading-relaxed">
              {configTab === 'json'
                ? mcpJsonSnippet
                : configTab === 'claude'
                  ? claudeCliSnippet
                  : curlUploadSnippet}
            </pre>
            <button
              type="button"
              onClick={() =>
                copyText(
                  `cfg_${configTab}`,
                  configTab === 'json'
                    ? mcpJsonSnippet
                    : configTab === 'claude'
                      ? claudeCliSnippet
                      : curlUploadSnippet,
                )
              }
              className="absolute top-2.5 right-2.5 flex items-center gap-1 px-2.5 py-1 rounded bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-[11px] text-zinc-200 transition"
            >
              {copiedId === `cfg_${configTab}` ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              {copiedId === `cfg_${configTab}` ? 'Copiado' : 'Copiar'}
            </button>
          </div>

          <div className="text-[11px] text-zinc-400 flex flex-wrap items-center justify-between gap-2">
            <span>
              Endpoint MCP:{' '}
              <code className="font-mono text-zinc-200">{MCP_ENDPOINT_URL}</code>
            </span>
            {!revealedKey && (
              <span className="text-zinc-500">
                Gere uma chave acima para preencher o snippet automaticamente.
              </span>
            )}
          </div>
        </section>

        {/* Section 3: Example Prompt + Available Tools */}
        <section className="space-y-4">
          <div className="rounded-xl bg-[#111114] border border-white/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-zinc-200">
                <Sparkles className="w-3.5 h-3.5 text-[#ff4d2e]" />
                Prompt de exemplo para testar
              </div>
              <p className="text-xs text-zinc-400 italic">“{examplePrompt}”</p>
            </div>
            <button
              type="button"
              onClick={() => copyText('prompt', examplePrompt)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.09] text-xs text-zinc-200 shrink-0"
            >
              {copiedId === 'prompt' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedId === 'prompt' ? 'Copiado' : 'Copiar prompt'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {MCP_TOOLS_CATALOG.map((tool) => (
              <div
                key={tool.name}
                className="rounded-xl bg-[#111114] border border-white/[0.07] p-4 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <code className="text-xs font-mono font-semibold text-zinc-100">{tool.name}</code>
                  <span className="px-2 py-0.5 rounded bg-[#18181c] border border-white/[0.08] text-[10px] font-mono text-zinc-400">
                    {tool.badge}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">{tool.desc}</p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
