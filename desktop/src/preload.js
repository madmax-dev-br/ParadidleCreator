const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("questSync", {
  getQuestStatus: () => ipcRenderer.invoke("quest:status"),
  installAdb: () => ipcRenderer.invoke("quest:install-adb"),
  listQuestSongs: () => ipcRenderer.invoke("quest:list-songs"),
  deleteQuestSong: (folderName) => ipcRenderer.invoke("quest:delete-song", folderName),
  listCommunitySongs: () => ipcRenderer.invoke("community:list"),
  installCommunitySong: (payload) => ipcRenderer.invoke("community:install", payload),
  pickAndInstallLocal: (payload) => ipcRenderer.invoke("local:pick-and-install", payload),
  installLocalPath: (payload) => ipcRenderer.invoke("local:install-path", payload),
  openStudioWeb: () => ipcRenderer.invoke("app:open-studio"),
  getPathForFile: (file) => (webUtils?.getPathForFile ? webUtils.getPathForFile(file) : file.path),
  onStatusLog: (cb) => ipcRenderer.on("status:log", (_e, data) => cb(data)),
  onDeepLinkInstall: (cb) => ipcRenderer.on("deeplink:install", (_e, data) => cb(data))
});
