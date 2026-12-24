const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const extract = require("extract-zip");
const { buildRlrrJson } = require("./rlrrBuilder");

const FIREBASE_PROJECT = "paradiddle-studio";
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT}/databases/(default)/documents`;
const RECORD_DOWNLOAD_URL = `https://southamerica-east1-${FIREBASE_PROJECT}.cloudfunctions.net/recordDownload`;
const QUEST_REMOTE_SONGS = "/sdcard/Paradiddle/Songs";
const STUDIO_WEB_URL = "https://madmax-dev-br.github.io/paradiddle-studio/";

let mainWindow = null;
let pendingDeepLinkSongId = null;

// Register custom protocol paradiddle-studio://install?songId=...
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient("paradiddle-studio", process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient("paradiddle-studio");
}

function extractSongIdFromUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.searchParams.get("songId") || null;
  } catch {
    return null;
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const deepUrl = argv.find((a) => String(a).startsWith("paradiddle-studio://"));
    if (deepUrl) {
      const songId = extractSongIdFromUrl(deepUrl);
      if (songId) mainWindow?.webContents.send("deeplink:install", { songId });
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  const songId = extractSongIdFromUrl(url);
  if (songId) {
    if (mainWindow) {
      mainWindow.webContents.send("deeplink:install", { songId });
    } else {
      pendingDeepLinkSongId = songId;
    }
  }
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 880,
    minHeight: 600,
    title: "Paradiddle Studio — Quest 3 Sync",
    backgroundColor: "#09090b",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, "index.html"));
  mainWindow.webContents.on("did-finish-load", () => {
    if (pendingDeepLinkSongId) {
      mainWindow.webContents.send("deeplink:install", { songId: pendingDeepLinkSongId });
      pendingDeepLinkSongId = null;
    }
  });
}

app.whenReady().then(createWindow);
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// ---- HELPERS ----
function execFile(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    childProcess.execFile(command, args, { timeout: 30000, ...options }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

function sanitizeFolderName(name, fallback = "Paradiddle_Song") {
  const clean = String(name || fallback)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 96);
  return clean || fallback;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function managedAdbDir() {
  return path.join(app.getPath("userData"), "platform-tools");
}

function managedAdbBinary() {
  return path.join(managedAdbDir(), process.platform === "win32" ? "adb.exe" : "adb");
}

async function fileExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

async function findAdb() {
  // 1) App-managed platform-tools (downloaded automatically!)
  const managed = managedAdbBinary();
  if (await fileExists(managed)) return managed;

  // 2) Common Android SDK / Homebrew paths
  const home = os.homedir();
  const candidates =
    process.platform === "win32"
      ? [
          path.join(home, "AppData", "Local", "Android", "Sdk", "platform-tools", "adb.exe"),
          "C:\\Android\\platform-tools\\adb.exe",
          "C:\\platform-tools\\adb.exe"
        ]
      : [
          path.join(home, "Library", "Android", "sdk", "platform-tools", "adb"),
          "/opt/homebrew/bin/adb",
          "/usr/local/bin/adb",
          path.join(home, "Android", "Sdk", "platform-tools", "adb")
        ];

  for (const c of candidates) {
    if (await fileExists(c)) return c;
  }

  // 3) System PATH
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const { stdout } = await execFile(cmd, ["adb"], { timeout: 5000 });
    const found = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (found) return found;
  } catch {
    // not found
  }
  return null;
}

async function downloadOfficialAdb() {
  const url =
    process.platform === "win32"
      ? "https://dl.google.com/android/repository/platform-tools-latest-windows.zip"
      : "https://dl.google.com/android/repository/platform-tools-latest-darwin.zip";

  mainWindow?.webContents.send("status:log", { message: "Baixando Android Platform-Tools oficial do Google..." });
  const zipPath = path.join(os.tmpdir(), `platform-tools-${Date.now()}.zip`);
  const resp = await fetch(url, { redirect: "follow" });
  if (!resp.ok || !resp.body) {
    throw new Error(`Falha ao baixar ADB oficial (HTTP ${resp.status})`);
  }
  await pipeline(Readable.fromWeb(resp.body), fs.createWriteStream(zipPath));

  mainWindow?.webContents.send("status:log", { message: "Extraindo ADB..." });
  const targetParent = app.getPath("userData");
  await fsp.rm(managedAdbDir(), { recursive: true, force: true });
  await extract(zipPath, { dir: targetParent });
  await fsp.rm(zipPath, { force: true });

  const bin = managedAdbBinary();
  if (process.platform !== "win32" && (await fileExists(bin))) {
    await fsp.chmod(bin, 0o755);
  }
  if (!(await fileExists(bin))) {
    throw new Error("ADB não encontrado após extração.");
  }
  return bin;
}

async function detectQuestStatus() {
  const adbPath = await findAdb();
  if (!adbPath) {
    return { adbInstalled: false, status: "no_adb", devices: [] };
  }
  try {
    const { stdout } = await execFile(adbPath, ["devices", "-l"], { timeout: 10000 });
    const lines = stdout
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.trim())
      .filter(Boolean);

    const devices = [];
    for (const line of lines) {
      const parts = line.split(/\s+/);
      const serial = parts[0];
      const state = parts[1] || "unknown";
      const modelMatch = line.match(/model:([^\s]+)/);
      let model = modelMatch ? modelMatch[1].replace(/_/g, " ") : "Android / Quest";

      if (state === "device") {
        try {
          const prop = await execFile(adbPath, ["-s", serial, "shell", "getprop", "ro.product.model"], { timeout: 4000 });
          if (prop.stdout.trim()) model = prop.stdout.trim();
        } catch {
          // keep parsed model
        }
      }
      devices.push({ serial, state, model });
    }

    const authorized = devices.find((d) => d.state === "device");
    const unauthorized = devices.find((d) => d.state === "unauthorized");
    const status = authorized ? "connected" : unauthorized ? "unauthorized" : "disconnected";
    return { adbInstalled: true, adbPath, status, devices, activeDevice: authorized || unauthorized || null };
  } catch (err) {
    return { adbInstalled: true, adbPath, status: "error", error: err.message, devices: [] };
  }
}

async function listQuestSongs() {
  const info = await detectQuestStatus();
  if (info.status !== "connected" || !info.activeDevice) {
    return { connected: false, songs: [] };
  }
  const adb = info.adbPath;
  const serial = info.activeDevice.serial;
  await execFile(adb, ["-s", serial, "shell", "mkdir", "-p", QUEST_REMOTE_SONGS]);
  const { stdout } = await execFile(adb, ["-s", serial, "shell", "ls", "-1", QUEST_REMOTE_SONGS], { timeout: 15000 });
  const songs = stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("."));
  return { connected: true, device: info.activeDevice, songs: songs.sort((a, b) => a.localeCompare(b)) };
}

async function pushFolderToQuest(localFolder, folderName) {
  const info = await detectQuestStatus();
  if (info.status !== "connected" || !info.activeDevice) {
    throw new Error(
      info.status === "unauthorized"
        ? "Coloque o Meta Quest 3 e aceite a mensagem 'Permitir depuração USB'."
        : "Nenhum Meta Quest 3 conectado via USB. Plugue o headset com Modo Desenvolvedor ativado."
    );
  }
  const adb = info.adbPath;
  const serial = info.activeDevice.serial;
  const remoteTarget = `${QUEST_REMOTE_SONGS}/${folderName}`;

  mainWindow?.webContents.send("status:log", { message: `Preparando ${remoteTarget} no Quest 3...` });
  await execFile(adb, ["-s", serial, "shell", "mkdir", "-p", QUEST_REMOTE_SONGS], { timeout: 20000 });
  await execFile(adb, ["-s", serial, "shell", "rm", "-rf", shellQuote(remoteTarget)], { timeout: 20000 });

  mainWindow?.webContents.send("status:log", { message: `Enviando arquivos via USB para o Meta Quest 3...` });
  await execFile(adb, ["-s", serial, "push", localFolder, QUEST_REMOTE_SONGS], { timeout: 180000 });
  return remoteTarget;
}

async function installFolderToPcvr(localFolder, folderName, customDir) {
  const baseDir = customDir || path.join(os.homedir(), "Documents", "Paradiddle", "Songs");
  await fsp.mkdir(baseDir, { recursive: true });
  const dest = path.join(baseDir, folderName);
  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.cp(localFolder, dest, { recursive: true });
  return dest;
}

// ---- FIRESTORE REST DECODER (No Firebase Admin credentials needed for public catalog!) ----
function decodeFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("stringValue" in val) return val.stringValue;
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("timestampValue" in val) return Date.parse(val.timestampValue) || Date.now();
  if ("nullValue" in val) return null;
  if ("arrayValue" in val) return (val.arrayValue.values || []).map(decodeFirestoreValue);
  if ("mapValue" in val) {
    const out = {};
    const fields = val.mapValue.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function decodeFirestoreDoc(docObj) {
  const id = String(docObj.name || "").split("/").pop();
  const fields = docObj.fields || {};
  const data = { id };
  for (const [k, v] of Object.entries(fields)) {
    data[k] = decodeFirestoreValue(v);
  }
  return data;
}

async function fetchCommunitySongs() {
  const res = await fetch(`${FIRESTORE_BASE}/songs?pageSize=60`);
  if (!res.ok) throw new Error(`Falha ao consultar comunidade (HTTP ${res.status})`);
  const json = await res.json();
  const docs = (json.documents || []).map(decodeFirestoreDoc);
  docs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return docs;
}

async function fetchCommunitySongAndChart(songId) {
  const [sRes, cRes] = await Promise.all([
    fetch(`${FIRESTORE_BASE}/songs/${encodeURIComponent(songId)}`),
    fetch(`${FIRESTORE_BASE}/songs/${encodeURIComponent(songId)}/chart/main`)
  ]);
  if (!sRes.ok) throw new Error(`Música não encontrada (${songId})`);
  const meta = decodeFirestoreDoc(await sRes.json());
  const chart = cRes.ok ? decodeFirestoreDoc(await cRes.json()) : { events: [], bpmEvents: [] };
  return { meta, chart };
}

async function installCommunitySong(songId, targetMode = "quest", pcvrDir = "") {
  mainWindow?.webContents.send("status:log", { message: "Baixando partitura da comunidade Paradiddle Studio..." });
  const { meta, chart } = await fetchCommunitySongAndChart(songId);
  const folderName = sanitizeFolderName(`${meta.artist ? meta.artist + " - " : ""}${meta.title}`);
  const stagingRoot = path.join(os.tmpdir(), `ps-stage-${Date.now()}`);
  const songDir = path.join(stagingRoot, folderName);
  await fsp.mkdir(songDir, { recursive: true });

  try {
    const audioFiles = {};
    const media = meta.media && typeof meta.media === "object" ? meta.media : {};

    // Download stored official Paradiddle VR Ogg Vorbis audio & MIDI from Firebase Storage
    if (media.songUrl) {
      const songName = sanitizeFolderName(media.songFileName || "song.ogg", "song.ogg");
      mainWindow?.webContents.send("status:log", { message: `Baixando áudio (${songName}) do Firebase Storage...` });
      const res = await fetch(media.songUrl);
      if (res.ok) {
        await fsp.writeFile(path.join(songDir, songName), Buffer.from(await res.arrayBuffer()));
        audioFiles.songTrack = songName;
      }
    }
    if (media.drumsUrl) {
      const drumsName = sanitizeFolderName(media.drumsFileName || "drums.ogg", "drums.ogg");
      mainWindow?.webContents.send("status:log", { message: `Baixando stem de bateria (${drumsName})...` });
      const res = await fetch(media.drumsUrl);
      if (res.ok) {
        await fsp.writeFile(path.join(songDir, drumsName), Buffer.from(await res.arrayBuffer()));
        audioFiles.drumTrack = drumsName;
      }
    }
    if (media.previewUrl) {
      const previewName = sanitizeFolderName(media.previewFileName || "preview.ogg", "preview.ogg");
      const res = await fetch(media.previewUrl);
      if (res.ok) {
        await fsp.writeFile(path.join(songDir, previewName), Buffer.from(await res.arrayBuffer()));
        audioFiles.previewTrack = previewName;
      }
    }
    if (media.midiUrl) {
      const midiName = sanitizeFolderName(media.midiFileName || "original.mid", "original.mid");
      const res = await fetch(media.midiUrl);
      if (res.ok) {
        await fsp.writeFile(path.join(songDir, midiName), Buffer.from(await res.arrayBuffer()));
      }
    }

    if (meta.coverDataUrl && String(meta.coverDataUrl).includes(",")) {
      const rawCover = String(meta.coverDataUrl);
      const isPng = rawCover.startsWith("data:image/png");
      const isJpeg = rawCover.startsWith("data:image/jpeg") || rawCover.startsWith("data:image/jpg");
      if (isPng || isJpeg) {
        const coverFileName = isPng ? "cover.png" : "cover.jpg";
        const b64 = rawCover.split(",")[1];
        await fsp.writeFile(path.join(songDir, coverFileName), Buffer.from(b64, "base64"));
        audioFiles.coverFileName = coverFileName;
      }
    }

    const diffs =
      Array.isArray(meta.difficulties) && meta.difficulties.length > 0
        ? meta.difficulties
        : ["Easy", "Medium", "Hard", "Expert"];
    for (const diff of diffs) {
      const rlrr = buildRlrrJson(meta, chart, diff, audioFiles);
      await fsp.writeFile(path.join(songDir, `${folderName}_${diff}.rlrr`), rlrr, "utf8");
    }

    const installedPath =
      targetMode === "pcvr"
        ? await installFolderToPcvr(songDir, folderName, pcvrDir)
        : await pushFolderToQuest(songDir, folderName);

    // Notify rate-limited & IP-deduplicated Cloud Function download counter (non-blocking)
    fetch(RECORD_DOWNLOAD_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { songId } })
    }).catch(() => {});

    return { ok: true, folderName, installedPath, title: meta.title };
  } finally {
    await fsp.rm(stagingRoot, { recursive: true, force: true });
  }
}

async function installLocalPath(inputPath, targetMode = "quest", pcvrDir = "") {
  const stat = await fsp.stat(inputPath);
  const stagingRoot = path.join(os.tmpdir(), `ps-local-${Date.now()}`);
  await fsp.mkdir(stagingRoot, { recursive: true });

  try {
    let songDir;
    let folderName;

    if (stat.isDirectory()) {
      folderName = sanitizeFolderName(path.basename(inputPath));
      songDir = path.join(stagingRoot, folderName);
      await fsp.cp(inputPath, songDir, { recursive: true });
    } else if (inputPath.toLowerCase().endsWith(".zip")) {
      const extractDir = path.join(stagingRoot, "extracted");
      await fsp.mkdir(extractDir, { recursive: true });
      await extract(inputPath, { dir: extractDir });
      const entries = (await fsp.readdir(extractDir, { withFileTypes: true })).filter(
        (e) => e.name !== "__MACOSX" && e.name !== ".DS_Store"
      );
      if (entries.length === 1 && entries[0].isDirectory()) {
        folderName = sanitizeFolderName(entries[0].name);
        songDir = path.join(stagingRoot, folderName);
        await fsp.cp(path.join(extractDir, entries[0].name), songDir, { recursive: true });
      } else {
        folderName = sanitizeFolderName(path.basename(inputPath, ".zip").replace(/_Paradiddle$/i, ""));
        songDir = path.join(stagingRoot, folderName);
        await fsp.mkdir(songDir, { recursive: true });
        for (const e of entries) {
          await fsp.cp(path.join(extractDir, e.name), path.join(songDir, e.name), { recursive: true });
        }
      }
    } else if (inputPath.toLowerCase().endsWith(".rlrr")) {
      folderName = sanitizeFolderName(path.basename(inputPath, ".rlrr"));
      songDir = path.join(stagingRoot, folderName);
      await fsp.mkdir(songDir, { recursive: true });
      await fsp.copyFile(inputPath, path.join(songDir, path.basename(inputPath)));
    } else {
      throw new Error("Selecione um arquivo .zip do Paradiddle Studio, uma pasta de música ou um .rlrr.");
    }

    const installedPath =
      targetMode === "pcvr"
        ? await installFolderToPcvr(songDir, folderName, pcvrDir)
        : await pushFolderToQuest(songDir, folderName);

    return { ok: true, folderName, installedPath };
  } finally {
    await fsp.rm(stagingRoot, { recursive: true, force: true });
  }
}

// ---- IPC HANDLERS ----
ipcMain.handle("quest:status", () => detectQuestStatus());
ipcMain.handle("quest:install-adb", () => downloadOfficialAdb());
ipcMain.handle("quest:list-songs", () => listQuestSongs());

ipcMain.handle("quest:delete-song", async (_e, folderName) => {
  const info = await detectQuestStatus();
  if (info.status !== "connected" || !info.activeDevice) throw new Error("Quest 3 não conectado.");
  const remoteTarget = `${QUEST_REMOTE_SONGS}/${folderName}`;
  await execFile(info.adbPath, ["-s", info.activeDevice.serial, "shell", "rm", "-rf", shellQuote(remoteTarget)]);
  return { ok: true };
});

ipcMain.handle("community:list", () => fetchCommunitySongs());
ipcMain.handle("community:install", (_e, { songId, targetMode, pcvrDir }) =>
  installCommunitySong(songId, targetMode, pcvrDir)
);

ipcMain.handle("local:pick-and-install", async (_e, { kind, targetMode, pcvrDir }) => {
  const opts =
    kind === "folder"
      ? { properties: ["openDirectory"] }
      : {
          properties: ["openFile"],
          filters: [{ name: "Paradiddle Song (.zip / .rlrr)", extensions: ["zip", "rlrr"] }]
        };
  const res = await dialog.showOpenDialog(mainWindow, opts);
  if (res.canceled || !res.filePaths.length) return { canceled: true };
  return installLocalPath(res.filePaths[0], targetMode, pcvrDir);
});

ipcMain.handle("local:install-path", (_e, { filePath, targetMode, pcvrDir }) =>
  installLocalPath(filePath, targetMode, pcvrDir)
);

ipcMain.handle("app:open-studio", () => {
  void shell.openExternal(STUDIO_WEB_URL);
});
