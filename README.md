# Paradiddle Studio

Plataforma completa para **criar, tocar em 3D, compartilhar na comunidade e instalar no Meta Quest 2 / 3 / 3S** partituras de bateria (`.rlrr`) para o **Paradiddle VR**.

- **Web App (GitHub Pages):** https://madmax-dev-br.github.io/paradiddle-studio/
- **Releases App Desktop Nativo em Rust (Windows & macOS Quest 2/3 Sync):** https://github.com/madmax-dev-br/paradiddle-studio/releases/latest

## O que tem no Paradiddle Studio

### 1. Comunidade de Músicas (`#/community`)
- Explore, busque por banda/álbum/gênero e filtre partituras criadas pela comunidade.
- **Sem necessidade de conta** para ouvir, tocar ao vivo no emulador 3D integrado, ver a partitura de bateria, editar ou baixar o pacote `.zip` completo (4 dificuldades).
- **Login gratuito (Google ou E-mail/Senha via Firebase Auth)** apenas para publicar suas músicas, subir capa do álbum, avaliar, comentar, versionar edições e gerenciar suas criações.

### 2. Studio 3D Integrado (`#/studio`)
- **Emulador 3D de Bateria (10 peças)** com **samples acústicos reais de estúdio** (AVL Black Pearl & Red Zeppelin com 3 camadas de velocity por peça + Metal Tight + Roland TR-808), partitura de bateria (PAS 5 linhas / MusicXML) e gravação ao vivo.
- **Note Highway 3D estilo Guitar Hero** com chamas/faíscas de impacto na barra, linhas de compasso, clock unificado Web Audio com *lookahead* e compensação de latência.
- **Modo Jogar** com pontuação (`PERFECT / GOOD / MISS`) via mouse 3D, teclado ou **bateria eletrônica USB-MIDI (Web MIDI API)**.
- **MP3 → Separação de Bateria IA → Notas `.rlrr` (100% no navegador com WebGPU):** roda o modelo especialista de bateria **Demucs FT (`htdemucs_ft` ONNX FP16)** + **ADTOF** diretamente no navegador via ONNX Runtime WebGPU (com cache local permanente e fallback automático para ADTOF), gerando `drums.ogg`, `song.ogg` (sem bateria) e notas `.rlrr` sem precisar de servidor local. Também suporta import/export de `.mid`, `.rlrr` e `.zip`, além do backend Python opcional (`./start.sh`).

### 3. App Desktop Quest 2 / 3 Sync (`desktop/` — 100% Rust Nativo, Zero Electron)
- Aplicativo nativo ultraleve (~5 MB) escrito em **Rust** (`eframe`/`egui` + `reqwest`/`rustls` + `zip` + `image`) para **Windows x64**, **macOS Apple Silicon (arm64)** e **macOS Intel (x64)**.
- Plugue seu **Meta Quest 2 / 3 / 3S** via USB-C (Modo Desenvolvedor ativado): o app detecta o headset automaticamente, baixa o **ADB oficial do Google** em 1 clique caso o computador não tenha, e instala músicas da comunidade ou arquivos `.zip` / `.rlrr` direto em `/sdcard/Paradiddle/Songs`.
- Também lista e remove músicas já instaladas no Quest e suporta instalação PCVR (`Documents/Paradiddle/Songs`).

## Como rodar localmente

### Studio Web + Backend IA opcional
```bash
./start.sh
# Abre em http://127.0.0.1:8765
```

### App Desktop Nativo em Rust (Windows / macOS)
```bash
cd desktop
cargo run --release
```
