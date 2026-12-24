# ParadidleCreator AI Studio

Estúdio completo para **gerar mapas de bateria do Paradiddle VR (`.rlrr`) automaticamente a partir de qualquer MP3** usando modelos open-source locais (**Meta Demucs** + **ADTOF-PyTorch**), além de importação de MIDI/RLRR, **emulador 3D interativo de bateria com Note Highway**, editor de notas com waveform e sincronia com YouTube.

## Recursos Principais

### 1. MP3 → Separação de Bateria IA → Notas `.rlrr` (100% Local & Open Source)
- **Separação de Stems com Meta Demucs (`htdemucs` / `htdemucs_ft`)** acelerado em **Apple Silicon GPU (MPS)** ou CUDA/CPU:
  - Separa qualquer `.mp3`, `.wav`, `.flac`, `.ogg` ou `.m4a` em:
    - `song.ogg` — música **sem bateria** (backing track nativo do Paradiddle!)
    - `drums.ogg` — **bateria isolada**
    - `preview.ogg` — prévia de 20s com fade automático
- **Transcrição Neural Automática (`ADTOF-PyTorch Frame_RNN`) + Classificador Acústico**:
  - Detecta bumbo, caixa, chimbal, tons e pratos no stem isolado de bateria.
  - Sub-classifica automaticamente **Tom 1 / Tom 2 / Surdo** por análise de pitch fundamental, **Chimbal Fechado vs Aberto** por decay de alta frequência, **Crash 15"/17" vs Ride 17"/20"** por cadência rítmica + energia espectral, além de extrair **velocidades reais (`vel 1–127`)** e **BPM**.
- **IA Tuning Instantâneo (< 0,3s)**:
  - As ativações neurais ficam em cache no projeto — ajuste sensibilidade por peça, quantização (`Off / 1/8 / 1/16 / 1/32`) e filtros sem precisar rodar o Demucs de novo.

### 2. Emulador 3D de Bateria Turbinado (Three.js + Web Audio Studio)
- **Kit 3D Completo de 10 Peças** fiel ao layout oficial do Paradiddle (`defaultset.rlrr`):
  - Bumbo 22" com pedal e batedor animado, caixa com canoas/aros metálicos, 3 tons com LED por peça, chimbal com 2 pratos que abrem/fecham fisicamente, Crash 15"/17" e Ride 17"/20" com física de balanço por mola e anéis de impacto.
  - **Baquetas 3D animadas** (esquerda e direita) que acompanham o chart e seus cliques/teclas.
  - **Note Highway 3D** integrada com velocidade ajustável, 4 câmeras (`POV`, `Topo`, `Palco`, `Livre`) e órbita/zoom no mouse.
- **Motor de Áudio Multi-Kit (Web Audio API)** com 4 kits selecionáveis ao vivo:
  - **Acoustic Pro** (síntese multicamada com reverb de sala por convolução, compressor master e *choke* real no chimbal)
  - **Roland TR-808** (timbres analógicos clássicos)
  - **Metal Punch** (click agressivo de bumbo e caixa comprimida)
  - **Lo-Fi Vinyl** (timbre quente e vintage)
- **Modo Jogar (Teclado, Mouse 3D e Web MIDI)**:
  - Toque clicando diretamente nos tambores em 3D, pelo teclado (`Q E A S W R F U J K SPACE`), ou plugando sua **bateria eletrônica USB-MIDI** via Web MIDI API com pontuação (`PERFECT / GOOD / MISS`, combo e precisão).

### 3. Editor de Timeline, Mixer de Stems & YouTube Sync
- Piano-roll multipista com **waveform da bateria isolada** ao fundo, zoom, snap (`1/8`, `1/16`, `Livre`), adição/remoção/arraste de notas, ajuste de velocity, mute por peça e Loop A-B.
- Mixer independente para `Música (sem bateria)`, `Bateria Original (Demucs)`, `Emulador 3D`, `Reverb` e `Metrônomo`, com presets de escuta rápida (*Sem Bateria p/ Praticar*, *Só Bateria IA*, *Mix + Notas*).
- Painel **YouTube Sync** sincronizado ao play/pause e offset em milissegundos.

### 4. Exportação Oficial Paradiddle VR (v0.7)
- **Pasta Completa Paradiddle (`.zip`)** com:
  - 4 dificuldades geradas automaticamente (`_Easy.rlrr`, `_Medium.rlrr`, `_Hard.rlrr`, `_Expert.rlrr`)
  - `song.ogg` (sem bateria), `drums.ogg` (bateria isolada), `preview.ogg`, `cover.png` e `_drums.mid`
- Compatível direto com **PCVR** (`Documents/Paradiddle/Songs/`) e **Meta Quest** (`/sdcard/Paradiddle/Songs/`).

## Como Rodar

### Pré-requisitos
- Python 3.11+ (recomendado `uv`)
- Node.js 20+
- `ffmpeg`

### Inicialização Rápida
```bash
./start.sh
```
Depois abra: **http://127.0.0.1:8765**

### Desenvolvimento (Frontend + Backend separados)
```bash
# Terminal 1 — Backend IA (FastAPI + Demucs + ADTOF)
cd backend
uv venv --python 3.11 .venv
uv pip install --python .venv/bin/python -e .
.venv/bin/uvicorn app.main:app --reload --port 8765

# Terminal 2 — Frontend (Vite + React + Three.js)
cd frontend
npm install
npm run dev
```
