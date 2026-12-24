# Paradiddle Studio

Plataforma completa para **criar, tocar em 3D, compartilhar na comunidade e instalar no Meta Quest 3** partituras de bateria (`.rlrr`) para o **Paradiddle VR**.

- **Web App (GitHub Pages):** https://madmax-dev-br.github.io/paradiddle-studio/
- **Releases App Desktop (Windows & macOS Quest 3 Sync):** https://github.com/madmax-dev-br/paradiddle-studio/releases/latest

## O que tem no Paradiddle Studio

### 1. Comunidade de Músicas (`#/community`)
- Explore, busque por banda/álbum/gênero e filtre partituras criadas pela comunidade.
- **Sem necessidade de conta** para ouvir, tocar ao vivo no emulador 3D integrado, editar ou baixar o pacote `.zip` completo (4 dificuldades).
- **Login gratuito (Google ou E-mail/Senha via Firebase Auth)** apenas para publicar suas músicas, subir capa do álbum, configurar YouTube Sync e gerenciar suas criações.

### 2. Studio 3D Integrado (`#/studio`)
- **Emulador 3D de Bateria (10 peças)** com **samples acústicos reais de estúdio** (AVL Black Pearl & Red Zeppelin com 3 camadas de velocity por peça + Metal Tight + Roland TR-808).
- **Note Highway 3D estilo Guitar Hero** com chamas/faíscas de impacto na barra, linhas de compasso, clock unificado Web Audio com *lookahead* e compensação de latência.
- **Modo Jogar** com pontuação (`PERFECT / GOOD / MISS`) via mouse 3D, teclado ou **bateria eletrônica USB-MIDI (Web MIDI API)**.
- **MP3 → Separação de Bateria IA → Notas `.rlrr`:** rodando localmente (`./start.sh`), usa **Meta Demucs (`htdemucs` / `htdemucs_ft` Drums Ultra na GPU MPS/CUDA)** + **ADTOF-PyTorch** para isolar a bateria (`drums.ogg` + `song.ogg` sem bateria) e gerar as notas automaticamente. No site estático (`github.io`), funciona direto no navegador com Web Audio DSP + import/export de `.mid`, `.rlrr` e `.zip`.

### 3. App Desktop Quest 3 Sync (`desktop/` — Windows & macOS)
- Plugue seu **Meta Quest 3** via USB-C (Modo Desenvolvedor ativado): o app detecta o headset automaticamente, baixa o **ADB oficial do Google** em 1 clique caso o computador não tenha, e instala músicas da comunidade ou arquivos `.zip` / `.rlrr` direto em `/sdcard/Paradiddle/Songs`.
- Também lista e remove músicas já instaladas no Quest 3 e suporta instalação PCVR (`Documents/Paradiddle/Songs`).

## Como rodar localmente

### Studio Web + Backend IA (Demucs + ADTOF)
```bash
./start.sh
# Abre em http://127.0.0.1:8765
```

### App Desktop (Windows / macOS)
```bash
cd desktop
npm install
npm start
```
