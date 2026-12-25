use std::path::PathBuf;

pub const STUDIO_WEB_URL: &str = "https://madmax-dev-br.github.io/paradiddle-studio/";
pub const FIREBASE_PROJECT: &str = "paradiddle-studio";
pub const QUEST_REMOTE_SONGS: &str = "/sdcard/Paradiddle/Songs";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppTab {
    Community,
    LocalDrop,
    Installed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetMode {
    Quest,
    Pcvr,
}

impl TargetMode {
    pub fn label(self) -> &'static str {
        match self {
            TargetMode::Quest => "Meta Quest 2 / 3 / 3S (USB)",
            TargetMode::Pcvr => "PCVR (Documents/Paradiddle/Songs)",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsbState {
    Checking,
    NoAdb,
    Disconnected,
    Unauthorized,
    Connected,
    Error(String),
}

#[derive(Debug, Clone)]
pub struct QuestDevice {
    pub serial: String,
    pub state: String,
    pub model: String,
}

#[derive(Debug, Clone)]
pub struct QuestStatus {
    pub adb_installed: bool,
    pub adb_path: Option<PathBuf>,
    pub state: UsbState,
    pub active_device: Option<QuestDevice>,
}

impl Default for QuestStatus {
    fn default() -> Self {
        Self {
            adb_installed: false,
            adb_path: None,
            state: UsbState::Checking,
            active_device: None,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SongMedia {
    pub song_url: Option<String>,
    pub song_file_name: Option<String>,
    pub drums_url: Option<String>,
    pub drums_file_name: Option<String>,
    pub preview_url: Option<String>,
    pub preview_file_name: Option<String>,
    pub midi_url: Option<String>,
    pub midi_file_name: Option<String>,
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct CommunitySong {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub description: String,
    pub author_name: String,
    pub cover_data_url: String,
    pub bpm: f64,
    pub duration: f64,
    pub note_count: usize,
    pub difficulty: String,
    pub difficulties: Vec<String>,
    pub complexity: i32,
    pub downloads: u64,
    pub rating_avg: f64,
    pub rating_count: u64,
    pub created_at_ms: i64,
    pub media: SongMedia,
}

#[derive(Debug, Clone)]
pub struct CompactEvent {
    pub t: f64,
    pub i: String,
    pub v: i32,
    pub l: i32,
}

#[derive(Debug, Clone)]
pub struct BpmEvent {
    pub time: f64,
    pub bpm: f64,
}

#[derive(Debug, Clone, Default)]
pub struct SongChart {
    pub events: Vec<CompactEvent>,
    pub bpm_events: Vec<BpmEvent>,
    pub calibration_offset_ms: i32,
}

#[derive(Debug, Clone)]
pub struct AudioFiles {
    pub song_track: Option<String>,
    pub drum_track: Option<String>,
    pub preview_track: Option<String>,
    pub cover_file_name: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogKind {
    Info,
    Success,
    Error,
}

#[derive(Debug, Clone)]
pub struct LogBanner {
    pub message: String,
    pub kind: LogKind,
}

#[derive(Debug)]
pub enum WorkerEvent {
    UsbStatus(QuestStatus),
    CommunityLoaded(Result<Vec<CommunitySong>, String>),
    CoverDecoded {
        song_id: String,
        width: usize,
        height: usize,
        rgba: Vec<u8>,
    },
    InstalledSongsLoaded(Result<(bool, Vec<String>), String>),
    StatusLog(LogKind, String),
    InstallFinished {
        song_id: Option<String>,
        result: Result<String, String>,
    },
    AdbInstallFinished(Result<(), String>),
    SongDeleted(Result<String, String>),
}
