const usbBanner = document.getElementById("usbBanner");
const usbTitle = document.getElementById("usbTitle");
const usbSub = document.getElementById("usbSub");
const installAdbBtn = document.getElementById("installAdbBtn");
const refreshUsbBtn = document.getElementById("refreshUsbBtn");
const logBar = document.getElementById("logBar");
const targetModeEl = document.getElementById("targetMode");
const searchInput = document.getElementById("searchInput");
const communityGrid = document.getElementById("communityGrid");
const installedList = document.getElementById("installedList");

let allCommunitySongs = [];

function showLog(message, kind = "info") {
  logBar.textContent = message;
  logBar.className = `log-bar ${kind}`;
}

// Tabs
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.tab;
    document.getElementById(`tab-${target}`).classList.add("active");
    if (target === "installed") void refreshInstalled();
  });
});

document.getElementById("openWebBtn").addEventListener("click", () => {
  void window.questSync.openStudioWeb();
});

async function refreshUsb() {
  const info = await window.questSync.getQuestStatus();
  usbBanner.className = `usb-banner ${info.status}`;
  installAdbBtn.classList.toggle("hidden", info.adbInstalled);

  if (!info.adbInstalled) {
    usbTitle.textContent = "ADB não encontrado neste computador";
    usbSub.textContent = "Clique em 'Baixar ADB Oficial' para configurar o envio USB ao Meta Quest 2 / 3 automaticamente.";
  } else if (info.status === "connected" && info.activeDevice) {
    usbTitle.textContent = `${info.activeDevice.model} conectado via USB`;
    usbSub.textContent = `Pronto para instalar músicas direto em /sdcard/Paradiddle/Songs (${info.activeDevice.serial})`;
  } else if (info.status === "unauthorized") {
    usbTitle.textContent = "Meta Quest detectado — aguardando permissão USB";
    usbSub.textContent = "Coloque o headset e aceite o aviso 'Permitir depuração USB' no visor.";
  } else {
    usbTitle.textContent = "Nenhum Meta Quest 2 / 3 conectado";
    usbSub.textContent = "Conecte o Quest 2 ou Quest 3 no cabo USB-C com o Modo Desenvolvedor ativado (ou troque o destino para PCVR).";
  }
}

installAdbBtn.addEventListener("click", async () => {
  installAdbBtn.disabled = true;
  try {
    await window.questSync.installAdb();
    showLog("ADB oficial instalado com sucesso!", "success");
    await refreshUsb();
  } catch (err) {
    showLog(`Erro ao baixar ADB: ${err.message}`, "error");
  } finally {
    installAdbBtn.disabled = false;
  }
});

refreshUsbBtn.addEventListener("click", () => void refreshUsb());

// Community Catalog
function renderCommunity() {
  const q = searchInput.value.trim().toLowerCase();
  const list = allCommunitySongs.filter((s) => {
    if (!q) return true;
    return (
      String(s.title || "").toLowerCase().includes(q) ||
      String(s.artist || "").toLowerCase().includes(q) ||
      String(s.album || "").toLowerCase().includes(q) ||
      String(s.authorName || "").toLowerCase().includes(q)
    );
  });

  if (!list.length) {
    communityGrid.innerHTML = `<div class="empty-box" style="grid-column:1/-1">Nenhuma música encontrada na comunidade ainda. Publique pelo Paradiddle Studio Web ou use a aba 'Enviar ZIP / Pasta'.</div>`;
    return;
  }

  communityGrid.innerHTML = "";
  for (const song of list) {
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="card-cover">${song.coverDataUrl ? `<img src="${song.coverDataUrl}" alt="" />` : ""}</div>
      <div class="card-body">
        <div class="card-title">${escapeHtml(song.title || "Untitled")}</div>
        <div class="card-sub">${escapeHtml(song.artist || "Unknown")}${song.album ? ` · ${escapeHtml(song.album)}` : ""}</div>
        <div class="card-meta">${Math.round(song.bpm || 120)} BPM · ${song.noteCount || 0} notas · ${escapeHtml(song.difficulty || "Expert")}</div>
        <button class="btn-accent" style="margin-top:auto">Enviar para Quest 2 / 3</button>
      </div>
    `;
    card.querySelector("button").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Enviando...";
      try {
        const res = await window.questSync.installCommunitySong({
          songId: song.id,
          targetMode: targetModeEl.value
        });
        showLog(`Instalado com sucesso: ${res.folderName} → ${res.installedPath}`, "success");
      } catch (err) {
        showLog(`Erro: ${err.message}`, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "Enviar para Quest 2 / 3";
      }
    });
    communityGrid.appendChild(card);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

async function refreshCommunity() {
  try {
    allCommunitySongs = await window.questSync.listCommunitySongs();
    renderCommunity();
  } catch (err) {
    communityGrid.innerHTML = `<div class="empty-box" style="grid-column:1/-1">Erro ao carregar comunidade: ${escapeHtml(err.message)}</div>`;
  }
}

searchInput.addEventListener("input", renderCommunity);
document.getElementById("refreshCommunityBtn").addEventListener("click", () => void refreshCommunity());

// Local File / Drag & Drop Installer
const dropzone = document.getElementById("dropzone");
dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("dragover");
});
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
dropzone.addEventListener("drop", async (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  const filePath = window.questSync.getPathForFile(file);
  if (!filePath) return;
  try {
    const res = await window.questSync.installLocalPath({
      filePath,
      targetMode: targetModeEl.value
    });
    showLog(`Enviado para o Quest: ${res.folderName} → ${res.installedPath}`, "success");
  } catch (err) {
    showLog(`Erro ao enviar: ${err.message}`, "error");
  }
});

document.getElementById("pickZipBtn").addEventListener("click", async () => {
  try {
    const res = await window.questSync.pickAndInstallLocal({ kind: "file", targetMode: targetModeEl.value });
    if (!res.canceled) showLog(`Instalado: ${res.folderName} → ${res.installedPath}`, "success");
  } catch (err) {
    showLog(`Erro: ${err.message}`, "error");
  }
});

document.getElementById("pickFolderBtn").addEventListener("click", async () => {
  try {
    const res = await window.questSync.pickAndInstallLocal({ kind: "folder", targetMode: targetModeEl.value });
    if (!res.canceled) showLog(`Instalado: ${res.folderName} → ${res.installedPath}`, "success");
  } catch (err) {
    showLog(`Erro: ${err.message}`, "error");
  }
});

// Installed Quest 3 Songs
async function refreshInstalled() {
  installedList.innerHTML = `<div class="empty-box">Lendo /sdcard/Paradiddle/Songs no Meta Quest 2 / 3...</div>`;
  try {
    const res = await window.questSync.listQuestSongs();
    if (!res.connected) {
      installedList.innerHTML = `<div class="empty-box">Conecte seu Meta Quest 2 ou Quest 3 via USB para listar as músicas instaladas.</div>`;
      return;
    }
    if (!res.songs.length) {
      installedList.innerHTML = `<div class="empty-box">Nenhuma música customizada encontrada ainda em /sdcard/Paradiddle/Songs.</div>`;
      return;
    }
    installedList.innerHTML = "";
    for (const folder of res.songs) {
      const row = document.createElement("div");
      row.className = "installed-row";
      row.innerHTML = `<span>${escapeHtml(folder)}</span><button class="btn-ghost">Remover</button>`;
      row.querySelector("button").addEventListener("click", async () => {
        if (!confirm(`Remover "${folder}" do Meta Quest 3?`)) return;
        await window.questSync.deleteQuestSong(folder);
        showLog(`Removida do Quest 3: ${folder}`, "success");
        void refreshInstalled();
      });
      installedList.appendChild(row);
    }
  } catch (err) {
    installedList.innerHTML = `<div class="empty-box">Erro: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById("refreshInstalledBtn").addEventListener("click", () => void refreshInstalled());

// Live events from Main
window.questSync.onStatusLog(({ message }) => showLog(message, "info"));
window.questSync.onDeepLinkInstall(async ({ songId }) => {
  showLog(`Instalando música ${songId} recebida do Paradiddle Studio Web...`, "info");
  try {
    const res = await window.questSync.installCommunitySong({
      songId,
      targetMode: targetModeEl.value
    });
    showLog(`Instalado no Quest 3: ${res.title} → ${res.installedPath}`, "success");
  } catch (err) {
    showLog(`Erro no deep-link: ${err.message}`, "error");
  }
});

// Initial boot + USB auto-detection loop
void refreshUsb();
void refreshCommunity();
setInterval(() => void refreshUsb(), 3000);
