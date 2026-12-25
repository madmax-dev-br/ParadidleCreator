use std::fs;
use std::io::Cursor;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use image::ImageFormat;
use serde_json::{json, Value};

use crate::adb::{install_folder_to_pcvr, push_folder_to_quest};
use crate::models::{
    AudioFiles, BpmEvent, CommunitySong, CompactEvent, SongChart, SongMedia, TargetMode,
    FIREBASE_PROJECT,
};
use crate::rlrr::{build_rlrr_json, sanitize_folder_name};

fn firestore_base() -> String {
    format!("https://firestore.googleapis.com/v1/projects/{FIREBASE_PROJECT}/databases/(default)/documents")
}

fn record_download_url() -> String {
    format!("https://southamerica-east1-{FIREBASE_PROJECT}.cloudfunctions.net/recordDownload")
}

fn http_client(timeout_secs: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("Erro HTTP: {e}"))
}

fn decode_fs_value(val: &Value) -> Value {
    let Some(obj) = val.as_object() else {
        return Value::Null;
    };
    if let Some(s) = obj.get("stringValue").and_then(Value::as_str) {
        return Value::String(s.to_string());
    }
    if let Some(i) = obj.get("integerValue") {
        if let Some(s) = i.as_str() {
            if let Ok(n) = s.parse::<i64>() {
                return json!(n);
            }
        } else if let Some(n) = i.as_i64() {
            return json!(n);
        }
    }
    if let Some(d) = obj.get("doubleValue").and_then(Value::as_f64) {
        return json!(d);
    }
    if let Some(b) = obj.get("booleanValue").and_then(Value::as_bool) {
        return Value::Bool(b);
    }
    if let Some(ts) = obj.get("timestampValue").and_then(Value::as_str) {
        return Value::String(ts.to_string());
    }
    if let Some(arr) = obj
        .get("arrayValue")
        .and_then(|a| a.get("values"))
        .and_then(Value::as_array)
    {
        return Value::Array(arr.iter().map(decode_fs_value).collect());
    }
    if let Some(map) = obj
        .get("mapValue")
        .and_then(|m| m.get("fields"))
        .and_then(Value::as_object)
    {
        let mut out = serde_json::Map::new();
        for (k, v) in map {
            out.insert(k.clone(), decode_fs_value(v));
        }
        return Value::Object(out);
    }
    Value::Null
}

fn decode_fs_doc(doc: &Value) -> serde_json::Map<String, Value> {
    let mut out = serde_json::Map::new();
    if let Some(name) = doc.get("name").and_then(Value::as_str) {
        if let Some(id) = name.rsplit('/').next() {
            out.insert("id".to_string(), Value::String(id.to_string()));
        }
    }
    if let Some(fields) = doc.get("fields").and_then(Value::as_object) {
        for (k, v) in fields {
            out.insert(k.clone(), decode_fs_value(v));
        }
    }
    out
}

fn str_field(map: &serde_json::Map<String, Value>, key: &str) -> String {
    map.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn opt_str_field(map: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    let s = map.get(key).and_then(Value::as_str)?.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

fn f64_field(map: &serde_json::Map<String, Value>, key: &str, default: f64) -> f64 {
    map.get(key)
        .and_then(|v| v.as_f64().or_else(|| v.as_i64().map(|n| n as f64)))
        .unwrap_or(default)
}

fn i64_field(map: &serde_json::Map<String, Value>, key: &str, default: i64) -> i64 {
    map.get(key)
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|n| n as i64)))
        .unwrap_or(default)
}

fn parse_song_doc(map: &serde_json::Map<String, Value>) -> CommunitySong {
    let media_obj = map.get("media").and_then(Value::as_object);
    let media = if let Some(m) = media_obj {
        SongMedia {
            song_url: opt_str_field(m, "songUrl"),
            song_file_name: opt_str_field(m, "songFileName"),
            drums_url: opt_str_field(m, "drumsUrl"),
            drums_file_name: opt_str_field(m, "drumsFileName"),
            preview_url: opt_str_field(m, "previewUrl"),
            preview_file_name: opt_str_field(m, "previewFileName"),
            midi_url: opt_str_field(m, "midiUrl"),
            midi_file_name: opt_str_field(m, "midiFileName"),
        }
    } else {
        SongMedia::default()
    };

    let difficulties: Vec<String> = map
        .get("difficulties")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| {
            vec![
                "Easy".to_string(),
                "Medium".to_string(),
                "Hard".to_string(),
                "Expert".to_string(),
            ]
        });

    let created_str = str_field(map, "createdAt");
    let created_at_ms = created_str
        .len()
        .checked_sub(0)
        .map(|_| {
            // Simple lexicographical fallback weight from RFC3339 string or integer ms
            if let Some(n) = map.get("createdAt").and_then(Value::as_i64) {
                n
            } else {
                // Convert YYYY-MM-DDTHH:MM:SS into monotonic numeric key
                let digits: String = created_str.chars().filter(|c| c.is_ascii_digit()).take(14).collect();
                digits.parse::<i64>().unwrap_or(0)
            }
        })
        .unwrap_or(0);

    CommunitySong {
        id: str_field(map, "id"),
        title: {
            let t = str_field(map, "title");
            if t.is_empty() { "Untitled".to_string() } else { t }
        },
        artist: {
            let a = str_field(map, "artist");
            if a.is_empty() { "Unknown".to_string() } else { a }
        },
        album: str_field(map, "album"),
        description: str_field(map, "description"),
        author_name: {
            let a = str_field(map, "authorName");
            if a.is_empty() { "Paradiddle Studio".to_string() } else { a }
        },
        cover_data_url: str_field(map, "coverDataUrl"),
        bpm: f64_field(map, "bpm", 120.0),
        duration: f64_field(map, "duration", 30.0),
        note_count: i64_field(map, "noteCount", 0).max(0) as usize,
        difficulty: {
            let d = str_field(map, "difficulty");
            if d.is_empty() { "Expert".to_string() } else { d }
        },
        difficulties,
        complexity: i64_field(map, "complexity", 3) as i32,
        downloads: i64_field(map, "downloads", 0).max(0) as u64,
        rating_avg: f64_field(map, "ratingAvg", 0.0),
        rating_count: i64_field(map, "ratingCount", 0).max(0) as u64,
        created_at_ms,
        media,
    }
}

pub fn fetch_community_songs() -> Result<Vec<CommunitySong>, String> {
    let client = http_client(30)?;
    let url = format!("{}/songs?pageSize=60", firestore_base());
    let resp = client
        .get(&url)
        .send()
        .map_err(|e| format!("Falha ao consultar comunidade: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Falha ao consultar comunidade (HTTP {})", resp.status()));
    }
    let body: Value = resp
        .json()
        .map_err(|e| format!("JSON da comunidade inválido: {e}"))?;

    let mut songs: Vec<CommunitySong> = body
        .get("documents")
        .and_then(Value::as_array)
        .map(|docs| {
            docs.iter()
                .map(|d| parse_song_doc(&decode_fs_doc(d)))
                .collect()
        })
        .unwrap_or_default();

    songs.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
    Ok(songs)
}

pub fn fetch_song_and_chart(song_id: &str) -> Result<(CommunitySong, SongChart), String> {
    let client = http_client(30)?;
    let base = firestore_base();
    let s_url = format!("{base}/songs/{song_id}");
    let c_url = format!("{base}/songs/{song_id}/chart/main");

    let s_resp = client
        .get(&s_url)
        .send()
        .map_err(|e| format!("Falha ao buscar música: {e}"))?;
    if !s_resp.status().is_success() {
        return Err(format!("Música não encontrada ({song_id})"));
    }
    let s_val: Value = s_resp
        .json()
        .map_err(|e| format!("Metadados inválidos: {e}"))?;
    let meta = parse_song_doc(&decode_fs_doc(&s_val));

    let mut chart = SongChart::default();
    if let Ok(c_resp) = client.get(&c_url).send() {
        if c_resp.status().is_success() {
            if let Ok(c_val) = c_resp.json::<Value>() {
                let c_map = decode_fs_doc(&c_val);
                chart.calibration_offset_ms = i64_field(&c_map, "calibrationOffsetMs", 0) as i32;

                if let Some(arr) = c_map.get("events").and_then(Value::as_array) {
                    for item in arr {
                        if let Some(obj) = item.as_object() {
                            chart.events.push(CompactEvent {
                                t: f64_field(obj, "t", 0.0),
                                i: str_field(obj, "i"),
                                v: i64_field(obj, "v", 100) as i32,
                                l: i64_field(obj, "l", 0) as i32,
                            });
                        }
                    }
                }
                if let Some(arr) = c_map.get("bpmEvents").and_then(Value::as_array) {
                    for item in arr {
                        if let Some(obj) = item.as_object() {
                            chart.bpm_events.push(BpmEvent {
                                time: f64_field(obj, "time", 0.0),
                                bpm: f64_field(obj, "bpm", meta.bpm),
                            });
                        }
                    }
                }
            }
        }
    }

    Ok((meta, chart))
}

/// Decodes a `data:image/(webp|jpeg|png);base64,...` cover into RGBA pixels for GPU rendering in egui.
pub fn decode_cover_rgba(cover_data_url: &str, max_dim: u32) -> Option<(usize, usize, Vec<u8>)> {
    let comma = cover_data_url.find(',')?;
    let b64 = &cover_data_url[comma + 1..];
    let raw = base64::engine::general_purpose::STANDARD.decode(b64.trim()).ok()?;
    let img = image::load_from_memory(&raw).ok()?;
    let resized = if img.width() > max_dim || img.height() > max_dim {
        img.thumbnail(max_dim, max_dim)
    } else {
        img
    };
    let rgba = resized.to_rgba8();
    let (w, h) = rgba.dimensions();
    Some((w as usize, h as usize, rgba.into_raw()))
}

/// Converts any stored cover (WebP/PNG/JPEG data URL) into a clean `cover.jpg` JPEG buffer
/// so Paradiddle VR (Unreal Engine 4 on Quest 2/3) always renders the album cover cleanly.
fn cover_data_url_to_jpeg(cover_data_url: &str) -> Option<Vec<u8>> {
    let comma = cover_data_url.find(',')?;
    let b64 = &cover_data_url[comma + 1..];
    let raw = base64::engine::general_purpose::STANDARD.decode(b64.trim()).ok()?;
    let img = image::load_from_memory(&raw).ok()?;
    let rgb = img.to_rgb8();
    let mut buf = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(rgb)
        .write_to(&mut buf, ImageFormat::Jpeg)
        .ok()?;
    Some(buf.into_inner())
}

pub fn install_community_song<F: Fn(&str)>(
    song_id: &str,
    target_mode: TargetMode,
    on_log: F,
) -> Result<(String, String), String> {
    on_log("Baixando partitura da comunidade Paradiddle Studio...");
    let (meta, chart) = fetch_song_and_chart(song_id)?;
    let raw_folder = if meta.artist.is_empty() {
        meta.title.clone()
    } else {
        format!("{} - {}", meta.artist, meta.title)
    };
    let folder_name = sanitize_folder_name(&raw_folder, "Paradiddle_Song");

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let staging_root = std::env::temp_dir().join(format!("ps-rust-stage-{ts}"));
    let song_dir = staging_root.join(&folder_name);
    fs::create_dir_all(&song_dir).map_err(|e| format!("Erro ao criar pasta temporária: {e}"))?;

    let result = (|| -> Result<(String, String), String> {
        let client = http_client(120)?;
        let mut audio = AudioFiles {
            song_track: None,
            drum_track: None,
            preview_track: None,
            cover_file_name: None,
        };

        if let Some(url) = &meta.media.song_url {
            let fname = sanitize_folder_name(
                meta.media.song_file_name.as_deref().unwrap_or("song.ogg"),
                "song.ogg",
            );
            on_log(&format!("Baixando áudio ({fname})..."));
            if let Ok(resp) = client.get(url).send() {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes() {
                        fs::write(song_dir.join(&fname), &bytes)
                            .map_err(|e| format!("Erro ao salvar {fname}: {e}"))?;
                        audio.song_track = Some(fname);
                    }
                }
            }
        }

        if let Some(url) = &meta.media.drums_url {
            let fname = sanitize_folder_name(
                meta.media.drums_file_name.as_deref().unwrap_or("drums.ogg"),
                "drums.ogg",
            );
            on_log(&format!("Baixando stem de bateria ({fname})..."));
            if let Ok(resp) = client.get(url).send() {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes() {
                        fs::write(song_dir.join(&fname), &bytes)
                            .map_err(|e| format!("Erro ao salvar {fname}: {e}"))?;
                        audio.drum_track = Some(fname);
                    }
                }
            }
        }

        if let Some(url) = &meta.media.preview_url {
            let fname = sanitize_folder_name(
                meta.media.preview_file_name.as_deref().unwrap_or("preview.ogg"),
                "preview.ogg",
            );
            if let Ok(resp) = client.get(url).send() {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes() {
                        let _ = fs::write(song_dir.join(&fname), &bytes);
                        audio.preview_track = Some(fname);
                    }
                }
            }
        }

        if let Some(url) = &meta.media.midi_url {
            let fname = sanitize_folder_name(
                meta.media.midi_file_name.as_deref().unwrap_or("original.mid"),
                "original.mid",
            );
            if let Ok(resp) = client.get(url).send() {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes() {
                        let _ = fs::write(song_dir.join(&fname), &bytes);
                    }
                }
            }
        }

        if !meta.cover_data_url.is_empty() {
            if let Some(jpg_bytes) = cover_data_url_to_jpeg(&meta.cover_data_url) {
                let _ = fs::write(song_dir.join("cover.jpg"), jpg_bytes);
                audio.cover_file_name = Some("cover.jpg".to_string());
            }
        }

        for diff in &meta.difficulties {
            let rlrr = build_rlrr_json(&meta, &chart, diff, &audio);
            let rlrr_name = format!("{folder_name}_{diff}.rlrr");
            fs::write(song_dir.join(rlrr_name), rlrr)
                .map_err(|e| format!("Erro ao gravar .rlrr ({diff}): {e}"))?;
        }

        let installed_path = match target_mode {
            TargetMode::Pcvr => install_folder_to_pcvr(&song_dir, &folder_name)?,
            TargetMode::Quest => push_folder_to_quest(&song_dir, &folder_name, &on_log)?,
        };

        // Fire-and-forget rate-limited download counter
        let _ = client
            .post(record_download_url())
            .json(&json!({ "data": { "songId": song_id } }))
            .send();

        Ok((folder_name, installed_path))
    })();

    let _ = fs::remove_dir_all(&staging_root);
    result
}
