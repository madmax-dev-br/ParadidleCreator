use std::fs;
use std::io::{self, Cursor};
use std::path::{Path, PathBuf};
use std::process::Command;

use directories::{BaseDirs, ProjectDirs, UserDirs};

use crate::models::{QuestDevice, QuestStatus, UsbState, QUEST_REMOTE_SONGS};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn make_cmd(program: &Path) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn app_data_dir() -> PathBuf {
    if let Some(proj) = ProjectDirs::from("com", "ParadiddleStudio", "QuestSync") {
        return proj.data_local_dir().to_path_buf();
    }
    std::env::temp_dir().join("paradiddle-quest-sync")
}

pub fn managed_adb_dir() -> PathBuf {
    app_data_dir().join("platform-tools")
}

pub fn managed_adb_binary() -> PathBuf {
    managed_adb_dir().join(if cfg!(windows) { "adb.exe" } else { "adb" })
}

pub fn find_adb() -> Option<PathBuf> {
    let managed = managed_adb_binary();
    if managed.is_file() {
        return Some(managed);
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(base) = BaseDirs::new() {
        let home = base.home_dir();
        if cfg!(windows) {
            candidates.push(home.join("AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe"));
            candidates.push(PathBuf::from("C:\\Android\\platform-tools\\adb.exe"));
            candidates.push(PathBuf::from("C:\\platform-tools\\adb.exe"));
        } else {
            candidates.push(home.join("Library/Android/sdk/platform-tools/adb"));
            candidates.push(PathBuf::from("/opt/homebrew/bin/adb"));
            candidates.push(PathBuf::from("/usr/local/bin/adb"));
            candidates.push(home.join("Android/Sdk/platform-tools/adb"));
        }
    }

    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }

    // Lookup in system PATH
    let which_bin = if cfg!(windows) { "where" } else { "which" };
    let mut cmd = Command::new(which_bin);
    cmd.arg("adb");
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Ok(out) = cmd.output() {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            if let Some(first) = stdout.lines().map(str::trim).find(|l| !l.is_empty()) {
                let p = PathBuf::from(first);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }

    None
}

pub fn download_official_adb<F: Fn(&str)>(on_log: F) -> Result<PathBuf, String> {
    let url = if cfg!(windows) {
        "https://dl.google.com/android/repository/platform-tools-latest-windows.zip"
    } else if cfg!(target_os = "macos") {
        "https://dl.google.com/android/repository/platform-tools-latest-darwin.zip"
    } else {
        "https://dl.google.com/android/repository/platform-tools-latest-linux.zip"
    };

    on_log("Baixando Android Platform-Tools oficial do Google...");
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Erro HTTP: {e}"))?;

    let resp = client
        .get(url)
        .send()
        .map_err(|e| format!("Falha ao baixar ADB oficial: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Falha ao baixar ADB oficial (HTTP {})", resp.status()));
    }
    let bytes = resp
        .bytes()
        .map_err(|e| format!("Erro ao ler download do ADB: {e}"))?;

    on_log("Extraindo ADB oficial...");
    let target_parent = app_data_dir();
    fs::create_dir_all(&target_parent).map_err(|e| format!("Erro ao criar pasta de dados: {e}"))?;
    let _ = fs::remove_dir_all(managed_adb_dir());

    let cursor = Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("ZIP do ADB corrompido: {e}"))?;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Erro ao ler entrada do ZIP: {e}"))?;
        let Some(rel_path) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        let out_path = target_parent.join(rel_path);
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| format!("Erro mkdir: {e}"))?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("Erro mkdir pai: {e}"))?;
            }
            let mut outfile = fs::File::create(&out_path).map_err(|e| format!("Erro create: {e}"))?;
            io::copy(&mut entry, &mut outfile).map_err(|e| format!("Erro ao extrair arquivo: {e}"))?;

            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Some(mode) = entry.unix_mode() {
                    let _ = fs::set_permissions(&out_path, fs::Permissions::from_mode(mode));
                }
            }
        }
    }

    let bin = managed_adb_binary();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if bin.is_file() {
            let _ = fs::set_permissions(&bin, fs::Permissions::from_mode(0o755));
        }
    }

    if !bin.is_file() {
        return Err("Executável ADB não encontrado após extração.".to_string());
    }
    Ok(bin)
}

fn run_adb(adb: &Path, args: &[&str]) -> Result<String, String> {
    let out = make_cmd(adb)
        .args(args)
        .output()
        .map_err(|e| format!("Falha ao executar ADB: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if !out.status.success() {
        let msg = if !stderr.trim().is_empty() {
            stderr.trim().to_string()
        } else {
            stdout.trim().to_string()
        };
        return Err(format!("ADB falhou: {msg}"));
    }
    Ok(stdout)
}

pub fn detect_quest_status() -> QuestStatus {
    let Some(adb) = find_adb() else {
        return QuestStatus {
            adb_installed: false,
            adb_path: None,
            state: UsbState::NoAdb,
            active_device: None,
        };
    };

    let stdout = match run_adb(&adb, &["devices", "-l"]) {
        Ok(s) => s,
        Err(e) => {
            return QuestStatus {
                adb_installed: true,
                adb_path: Some(adb),
                state: UsbState::Error(e),
                active_device: None,
            };
        }
    };

    let mut devices: Vec<QuestDevice> = Vec::new();
    for line in stdout.lines().skip(1).map(str::trim).filter(|l| !l.is_empty()) {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 2 {
            continue;
        }
        let serial = parts[0].to_string();
        let state = parts[1].to_string();
        let mut model = parts
            .iter()
            .find_map(|p| p.strip_prefix("model:"))
            .map(|m| m.replace('_', " "))
            .unwrap_or_else(|| "Meta Quest".to_string());

        if state == "device" {
            if let Ok(prop) = run_adb(&adb, &["-s", &serial, "shell", "getprop", "ro.product.model"]) {
                let clean = prop.trim();
                if !clean.is_empty() {
                    model = clean.to_string();
                }
            }
        }

        devices.push(QuestDevice {
            serial,
            state,
            model,
        });
    }

    let authorized = devices.iter().find(|d| d.state == "device").cloned();
    let unauthorized = devices.iter().find(|d| d.state == "unauthorized").cloned();

    let state = if authorized.is_some() {
        UsbState::Connected
    } else if unauthorized.is_some() {
        UsbState::Unauthorized
    } else {
        UsbState::Disconnected
    };

    QuestStatus {
        adb_installed: true,
        adb_path: Some(adb),
        state,
        active_device: authorized.or(unauthorized),
    }
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

pub fn list_quest_songs() -> Result<(bool, Vec<String>), String> {
    let info = detect_quest_status();
    let (Some(adb), Some(dev)) = (info.adb_path, info.active_device) else {
        return Ok((false, Vec::new()));
    };
    if info.state != UsbState::Connected {
        return Ok((false, Vec::new()));
    }

    let _ = run_adb(&adb, &["-s", &dev.serial, "shell", "mkdir", "-p", QUEST_REMOTE_SONGS]);
    let stdout = run_adb(&adb, &["-s", &dev.serial, "shell", "ls", "-1", QUEST_REMOTE_SONGS])?;

    let mut songs: Vec<String> = stdout
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('.'))
        .map(str::to_string)
        .collect();
    songs.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
    Ok((true, songs))
}

pub fn delete_quest_song(folder_name: &str) -> Result<(), String> {
    if folder_name.is_empty() || folder_name.contains("..") || folder_name.contains('/') {
        return Err("Nome de pasta inválido.".to_string());
    }
    let info = detect_quest_status();
    let (Some(adb), Some(dev)) = (info.adb_path, info.active_device) else {
        return Err("Meta Quest 2 / 3 não conectado via USB.".to_string());
    };
    if info.state != UsbState::Connected {
        return Err("Meta Quest 2 / 3 não conectado via USB.".to_string());
    }

    let remote_target = format!("{QUEST_REMOTE_SONGS}/{folder_name}");
    let quoted = shell_quote(&remote_target);
    run_adb(&adb, &["-s", &dev.serial, "shell", "rm", "-rf", &quoted])?;
    Ok(())
}

pub fn push_folder_to_quest<F: Fn(&str)>(
    local_folder: &Path,
    folder_name: &str,
    on_log: F,
) -> Result<String, String> {
    let info = detect_quest_status();
    if info.state == UsbState::Unauthorized {
        return Err(
            "Coloque o Meta Quest 2 / 3 e aceite a mensagem 'Permitir depuração USB' no visor."
                .to_string(),
        );
    }
    let (Some(adb), Some(dev)) = (info.adb_path, info.active_device) else {
        return Err(
            "Nenhum Meta Quest 2 / 3 conectado via USB. Plugue o headset com Modo Desenvolvedor ativado (ou troque o destino para PCVR)."
                .to_string(),
        );
    };
    if info.state != UsbState::Connected {
        return Err("Nenhum Meta Quest 2 / 3 autorizado conectado via USB.".to_string());
    }

    let remote_target = format!("{QUEST_REMOTE_SONGS}/{folder_name}");
    on_log(&format!("Preparando {remote_target} no headset..."));
    run_adb(&adb, &["-s", &dev.serial, "shell", "mkdir", "-p", QUEST_REMOTE_SONGS])?;
    let quoted = shell_quote(&remote_target);
    let _ = run_adb(&adb, &["-s", &dev.serial, "shell", "rm", "-rf", &quoted]);

    on_log("Enviando arquivos via USB para o Meta Quest 2 / 3...");
    let local_str = local_folder.to_string_lossy();
    run_adb(&adb, &["-s", &dev.serial, "push", &local_str, QUEST_REMOTE_SONGS])?;
    Ok(remote_target)
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

pub fn install_folder_to_pcvr(local_folder: &Path, folder_name: &str) -> Result<String, String> {
    let docs_dir = UserDirs::new()
        .and_then(|u| u.document_dir().map(|p| p.to_path_buf()))
        .or_else(|| BaseDirs::new().map(|b| b.home_dir().join("Documents")))
        .ok_or_else(|| "Não foi possível localizar a pasta Documentos.".to_string())?;

    let base_dir = docs_dir.join("Paradiddle").join("Songs");
    fs::create_dir_all(&base_dir).map_err(|e| format!("Erro ao criar pasta PCVR: {e}"))?;

    let dest = base_dir.join(folder_name);
    let _ = fs::remove_dir_all(&dest);
    copy_dir_recursive(local_folder, &dest)
        .map_err(|e| format!("Erro ao copiar arquivos para PCVR: {e}"))?;

    Ok(dest.to_string_lossy().to_string())
}
