use std::collections::HashMap;
use serde_json::{json, Value};
use crate::models::{AudioFiles, CommunitySong, CompactEvent, SongChart};

pub fn sanitize_folder_name(raw: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let bad = matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control();
        if bad {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    let collapsed: String = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed: String = collapsed.chars().take(96).collect();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

fn canonical_to_paradiddle(inst: &str) -> &'static str {
    match inst {
        "kick" => "BP_Kick_C_1",
        "snare" => "BP_Snare_C_1",
        "hihat" | "hihat_open" => "BP_HiHat_C_1",
        "tom1" => "BP_Tom1_C_1",
        "tom2" => "BP_Tom2_C_2",
        "floortom" => "BP_FloorTom_C_1",
        "crash15" => "BP_Crash15_C_1",
        "crash17" => "BP_Crash17_C_1",
        "ride17" => "BP_Ride17_C_1",
        "ride20" => "BP_Ride20_C_1",
        _ => "BP_Snare_C_1",
    }
}

fn default_paradiddle_kit() -> Value {
    json!([
        { "name": "BP_HiHat_C_1", "class": "BP_HiHat_C", "location": [17.22353, -34.08699, 94.211975], "rotation": [15.416171, 19.771341, 6.125736], "scale": [1, 1, 1] },
        { "name": "BP_Kick_C_1", "class": "BP_Kick_C", "location": [-69.758492, 60.319191, 34.294422], "rotation": [-96.766594, 2.265444, 38.000126], "scale": [1, 1, 1] },
        { "name": "BP_Crash15_C_1", "class": "BP_Crash15_C", "location": [27.7938, -37.487892, 132.343323], "rotation": [17.085356, 39.032425, -19.564053], "scale": [1.000001, 1.000001, 1] },
        { "name": "BP_Crash17_C_1", "class": "BP_Crash17_C", "location": [26.813931, 52.215088, 135.513931], "rotation": [-10.405132, 44.075054, 25.513369], "scale": [1, 1, 1] },
        { "name": "BP_FloorTom_C_1", "class": "BP_FloorTom_C", "location": [-1.75137, 42.720551, 61.630424], "rotation": [1.261108, 28.997799, 73.703827], "scale": [1, 1, 1] },
        { "name": "BP_Ride17_C_1", "class": "BP_Ride17_C", "location": [-14.226593, 61.129753, 105.472443], "rotation": [-27.074295, 19.200071, 15.730481], "scale": [1, 1, 1] },
        { "name": "BP_Ride20_C_1", "class": "BP_Ride20_C", "location": [-13.356556, 77.818153, 138.67569], "rotation": [18.895599, 42.784584, 101.073982], "scale": [1, 1, 1] },
        { "name": "BP_Snare_C_1", "class": "BP_Snare_C", "location": [17.106194, -1.370838, 68.553436], "rotation": [3.194685, 15.114579, 1.082093], "scale": [1, 1, 1] },
        { "name": "BP_Tom1_C_1", "class": "BP_Tom1_C", "location": [40.340771, -2.559204, 95.154297], "rotation": [-40.931034, 37.27087, -55.179005], "scale": [1, 1, 1] },
        { "name": "BP_Tom2_C_2", "class": "BP_Tom2_C", "location": [30.543972, 33.849445, 93.909325], "rotation": [14.762558, 52.847816, 50.355915], "scale": [1, 1, 1] }
    ])
}

pub fn reduce_difficulty(events: &[CompactEvent], difficulty: &str) -> Vec<CompactEvent> {
    if difficulty == "Expert" {
        return events.to_vec();
    }

    let mut sorted = events.to_vec();
    sorted.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));

    let mut last_time: HashMap<String, f64> = HashMap::new();
    let mut last_hand = -1.0_f64;
    let mut out = Vec::with_capacity(sorted.len());

    for ev in sorted {
        let inst = ev.i.as_str();
        let prev = *last_time.get(inst).unwrap_or(&-1.0);

        if difficulty == "Hard" {
            if ev.v < 56 && matches!(inst, "snare" | "hihat" | "hihat_open") {
                continue;
            }
            let gap = if inst == "kick" { 0.12 } else { 0.10 };
            if ev.t - prev < gap {
                continue;
            }
            last_time.insert(ev.i.clone(), ev.t);
            out.push(ev);
        } else if difficulty == "Medium" {
            if ev.v < 66 && matches!(inst, "snare" | "hihat" | "hihat_open") {
                continue;
            }
            let gap = if inst.starts_with("crash") {
                0.35
            } else if inst == "snare" {
                0.20
            } else if inst == "kick" {
                0.24
            } else {
                0.26
            };
            if ev.t - prev < gap {
                continue;
            }
            if inst != "kick" {
                if ev.t - last_hand < 0.14 && inst != "snare" && !inst.starts_with("crash") {
                    continue;
                }
                last_hand = ev.t;
            }
            last_time.insert(ev.i.clone(), ev.t);
            out.push(ev);
        } else {
            if matches!(inst, "tom1" | "tom2" | "floortom") && ev.v < 96 {
                continue;
            }
            let gap = if inst.starts_with("crash") {
                0.85
            } else if inst == "kick" {
                0.44
            } else if inst == "snare" {
                0.40
            } else {
                0.52
            };
            if ev.t - prev < gap {
                continue;
            }
            if inst != "kick" {
                if ev.t - last_hand < 0.26 && inst != "snare" && inst != "crash15" {
                    continue;
                }
                last_hand = ev.t;
            }
            last_time.insert(ev.i.clone(), ev.t);
            out.push(ev);
        }
    }

    out
}

/// Builds an official Paradiddle VR v0.7 `.rlrr` JSON string with consistent
/// `complexity` and `length` across all difficulty files inside the same folder.
pub fn build_rlrr_json(
    meta: &CommunitySong,
    chart: &SongChart,
    difficulty: &str,
    audio: &AudioFiles,
) -> String {
    let filtered = reduce_difficulty(&chart.events, difficulty);
    let last_time = chart
        .events
        .iter()
        .map(|e| e.t)
        .fold(0.0_f64, f64::max);
    let length = ((meta.duration.max(last_time + 1.0)) * 10000.0).round() / 10000.0;

    let song_tracks: Vec<String> = audio.song_track.iter().cloned().collect();
    let drum_tracks: Vec<String> = audio.drum_track.iter().cloned().collect();
    let song_preview = audio.preview_track.clone().unwrap_or_default();
    let cover_image_path = audio.cover_file_name.clone().unwrap_or_default();

    let events_json: Vec<Value> = filtered
        .iter()
        .map(|ev| {
            json!({
                "name": canonical_to_paradiddle(&ev.i),
                "vel": ev.v.clamp(1, 127),
                "loc": ev.l.max(0),
                "time": format!("{:.4}", ev.t.max(0.0)),
            })
        })
        .collect();

    let bpm_events_json: Vec<Value> = if !chart.bpm_events.is_empty() {
        chart
            .bpm_events
            .iter()
            .map(|b| json!({ "bpm": (b.bpm * 100.0).round() / 100.0, "time": (b.time * 10000.0).round() / 10000.0 }))
            .collect()
    } else {
        vec![json!({ "bpm": (meta.bpm * 100.0).round() / 100.0, "time": 0.0 })]
    };

    let root = json!({
        "version": 0.7,
        "authoringTool": "Paradiddle Studio Quest Sync (Rust)",
        "recordingMetadata": {
            "title": if meta.title.is_empty() { "Untitled Song" } else { &meta.title },
            "description": if meta.description.is_empty() { "Installed via Paradiddle Studio Quest Sync" } else { &meta.description },
            "coverImagePath": cover_image_path,
            "artist": if meta.artist.is_empty() { "Unknown Artist" } else { &meta.artist },
            "creator": if meta.author_name.is_empty() { "Paradiddle Studio" } else { &meta.author_name },
            "length": length,
            "complexity": meta.complexity.clamp(1, 5),
        },
        "audioFileData": {
            "songTracks": song_tracks,
            "drumTracks": drum_tracks,
            "songPreview": song_preview,
            "calibrationOffset": chart.calibration_offset_ms,
        },
        "instruments": default_paradiddle_kit(),
        "events": events_json,
        "bpmEvents": bpm_events_json,
    });

    serde_json::to_string_pretty(&root).unwrap_or_else(|_| "{}".to_string())
}
