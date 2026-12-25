use std::fs;
use std::io;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::adb::{install_folder_to_pcvr, push_folder_to_quest};
use crate::models::TargetMode;
use crate::rlrr::sanitize_folder_name;

const MAX_ZIP_UNCOMPRESSED_BYTES: u64 = 120 * 1024 * 1024;
const MAX_ZIP_ENTRIES: usize = 200;

fn copy_dir_recursive(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == "__MACOSX" || name_str == ".DS_Store" {
            continue;
        }
        let from = entry.path();
        let to = dst.join(&name);
        if entry.file_type()?.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

pub fn install_local_path<F: Fn(&str)>(
    input_path: &Path,
    target_mode: TargetMode,
    on_log: F,
) -> Result<(String, String), String> {
    if !input_path.exists() {
        return Err("Arquivo ou pasta não encontrado.".to_string());
    }

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let staging_root = std::env::temp_dir().join(format!("ps-rust-local-{ts}"));
    fs::create_dir_all(&staging_root).map_err(|e| format!("Erro ao criar pasta temporária: {e}"))?;

    let result = (|| -> Result<(String, String), String> {
        let folder_name: String;
        let song_dir;

        if input_path.is_dir() {
            let base = input_path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "Paradiddle_Song".to_string());
            folder_name = sanitize_folder_name(&base, "Paradiddle_Song");
            song_dir = staging_root.join(&folder_name);
            on_log(&format!("Preparando pasta {folder_name}..."));
            copy_dir_recursive(input_path, &song_dir)
                .map_err(|e| format!("Erro ao copiar pasta: {e}"))?;
        } else {
            let lower = input_path
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();

            if lower == "zip" {
                on_log("Extraindo arquivo .zip...");
                let extract_dir = staging_root.join("extracted");
                fs::create_dir_all(&extract_dir)
                    .map_err(|e| format!("Erro ao criar pasta de extração: {e}"))?;

                let file = fs::File::open(input_path)
                    .map_err(|e| format!("Erro ao abrir .zip: {e}"))?;
                let mut archive = zip::ZipArchive::new(file)
                    .map_err(|e| format!("Arquivo .zip inválido ou corrompido: {e}"))?;

                if archive.len() > MAX_ZIP_ENTRIES {
                    return Err(format!(
                        "O .zip contém arquivos demais ({} > {MAX_ZIP_ENTRIES}).",
                        archive.len()
                    ));
                }

                let mut total_bytes: u64 = 0;
                for i in 0..archive.len() {
                    let mut entry = archive
                        .by_index(i)
                        .map_err(|e| format!("Erro ao ler entrada do .zip: {e}"))?;
                    let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
                        continue;
                    };
                    let rel_str = rel.to_string_lossy();
                    if rel_str.starts_with("__MACOSX") || rel_str.ends_with(".DS_Store") {
                        continue;
                    }
                    total_bytes = total_bytes.saturating_add(entry.size());
                    if total_bytes > MAX_ZIP_UNCOMPRESSED_BYTES {
                        return Err("Conteúdo descompactado excede o limite de segurança (120 MB).".to_string());
                    }

                    let out_path = extract_dir.join(rel);
                    if entry.is_dir() {
                        fs::create_dir_all(&out_path)
                            .map_err(|e| format!("Erro mkdir: {e}"))?;
                    } else {
                        if let Some(parent) = out_path.parent() {
                            fs::create_dir_all(parent)
                                .map_err(|e| format!("Erro mkdir pai: {e}"))?;
                        }
                        let mut outfile = fs::File::create(&out_path)
                            .map_err(|e| format!("Erro create: {e}"))?;
                        io::copy(&mut entry, &mut outfile)
                            .map_err(|e| format!("Erro ao extrair arquivo: {e}"))?;
                    }
                }

                // Unwrap single top-level folder so Paradiddle never gets nested Song/Song/song.ogg
                let top_entries: Vec<_> = fs::read_dir(&extract_dir)
                    .map_err(|e| format!("Erro ao ler extração: {e}"))?
                    .filter_map(Result::ok)
                    .filter(|e| {
                        let n = e.file_name().to_string_lossy().to_string();
                        n != "__MACOSX" && n != ".DS_Store"
                    })
                    .collect();

                if top_entries.len() == 1 && top_entries[0].path().is_dir() {
                    let inner = top_entries[0].path();
                    let inner_name = inner
                        .file_name()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| "Paradiddle_Song".to_string());
                    folder_name = sanitize_folder_name(&inner_name, "Paradiddle_Song");
                    song_dir = staging_root.join(&folder_name);
                    copy_dir_recursive(&inner, &song_dir)
                        .map_err(|e| format!("Erro ao preparar pasta: {e}"))?;
                } else {
                    let stem = input_path
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| "Paradiddle_Song".to_string());
                    let cleaned_stem = stem
                        .strip_suffix("_Paradiddle")
                        .or_else(|| stem.strip_suffix("_paradiddle"))
                        .unwrap_or(&stem);
                    folder_name = sanitize_folder_name(cleaned_stem, "Paradiddle_Song");
                    song_dir = staging_root.join(&folder_name);
                    copy_dir_recursive(&extract_dir, &song_dir)
                        .map_err(|e| format!("Erro ao preparar pasta: {e}"))?;
                }
            } else if lower == "rlrr" {
                let stem = input_path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "Paradiddle_Song".to_string());
                folder_name = sanitize_folder_name(&stem, "Paradiddle_Song");
                song_dir = staging_root.join(&folder_name);
                fs::create_dir_all(&song_dir)
                    .map_err(|e| format!("Erro ao criar pasta: {e}"))?;
                let fname = input_path
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| format!("{folder_name}.rlrr"));
                fs::copy(input_path, song_dir.join(fname))
                    .map_err(|e| format!("Erro ao copiar .rlrr: {e}"))?;
            } else {
                return Err(
                    "Selecione um arquivo .zip do Paradiddle Studio, uma pasta de música ou um .rlrr."
                        .to_string(),
                );
            }
        }

        let installed_path = match target_mode {
            TargetMode::Pcvr => install_folder_to_pcvr(&song_dir, &folder_name)?,
            TargetMode::Quest => push_folder_to_quest(&song_dir, &folder_name, &on_log)?,
        };

        Ok((folder_name, installed_path))
    })();

    let _ = fs::remove_dir_all(&staging_root);
    result
}
