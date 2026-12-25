use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant};

use eframe::egui::{
    self, Align, Color32, ColorImage, CornerRadius, Frame, Layout, Margin, RichText, Sense, Stroke,
    TextureHandle, TextureOptions, Vec2,
};

use crate::adb::{delete_quest_song, detect_quest_status, download_official_adb, list_quest_songs};
use crate::firestore::{decode_cover_rgba, fetch_community_songs, install_community_song};
use crate::local_install::install_local_path;
use crate::models::{
    AppTab, CommunitySong, LogBanner, LogKind, QuestStatus, TargetMode, UsbState, WorkerEvent,
    QUEST_REMOTE_SONGS, STUDIO_WEB_URL,
};

// Matte Pro-Audio Dark Palette (exact match to Paradiddle Studio Web)
const BG_ROOT: Color32 = Color32::from_rgb(9, 9, 11); // #09090b
const BG_SURFACE: Color32 = Color32::from_rgb(17, 17, 20); // #111114
const BG_ELEVATED: Color32 = Color32::from_rgb(24, 24, 28); // #18181c
const BG_HOVER: Color32 = Color32::from_rgb(34, 34, 40); // #222228
const BORDER_SUBTLE: Color32 = Color32::from_rgba_premultiplied(255, 255, 255, 20);
const BORDER_STRONG: Color32 = Color32::from_rgba_premultiplied(255, 255, 255, 42);
const TEXT_PRIMARY: Color32 = Color32::from_rgb(244, 244, 245); // #f4f4f5
const TEXT_SECONDARY: Color32 = Color32::from_rgb(161, 161, 170); // #a1a1aa
const TEXT_MUTED: Color32 = Color32::from_rgb(113, 113, 122); // #71717a
const ACCENT: Color32 = Color32::from_rgb(255, 77, 46); // #ff4d2e
const ACCENT_HOVER: Color32 = Color32::from_rgb(255, 96, 68);
const GREEN: Color32 = Color32::from_rgb(34, 197, 94);
const AMBER: Color32 = Color32::from_rgb(245, 158, 11);
const RED: Color32 = Color32::from_rgb(239, 68, 68);

pub struct QuestSyncApp {
    tab: AppTab,
    target_mode: TargetMode,
    quest_status: QuestStatus,
    search_query: String,

    community_songs: Vec<CommunitySong>,
    community_loading: bool,
    community_error: Option<String>,
    cover_textures: HashMap<String, TextureHandle>,
    installing_song_ids: HashSet<String>,

    installed_songs: Vec<String>,
    installed_connected: bool,
    installed_loading: bool,
    installed_error: Option<String>,
    confirm_delete_folder: Option<String>,

    adb_installing: bool,
    local_busy: bool,
    log_banner: Option<LogBanner>,

    last_usb_poll: Instant,
    usb_poll_in_flight: bool,

    tx: Sender<WorkerEvent>,
    rx: Receiver<WorkerEvent>,
}

impl QuestSyncApp {
    pub fn new(cc: &eframe::CreationContext<'_>, initial_deeplink_song_id: Option<String>) -> Self {
        apply_matte_studio_style(&cc.egui_ctx);

        let (tx, rx) = mpsc::channel();
        let mut app = Self {
            tab: AppTab::Community,
            target_mode: TargetMode::Quest,
            quest_status: QuestStatus::default(),
            search_query: String::new(),
            community_songs: Vec::new(),
            community_loading: false,
            community_error: None,
            cover_textures: HashMap::new(),
            installing_song_ids: HashSet::new(),
            installed_songs: Vec::new(),
            installed_connected: false,
            installed_loading: false,
            installed_error: None,
            confirm_delete_folder: None,
            adb_installing: false,
            local_busy: false,
            log_banner: None,
            last_usb_poll: Instant::now() - Duration::from_secs(10),
            usb_poll_in_flight: false,
            tx,
            rx,
        };

        app.trigger_usb_refresh(&cc.egui_ctx);
        app.trigger_community_refresh(&cc.egui_ctx);

        if let Some(song_id) = initial_deeplink_song_id {
            app.log_banner = Some(LogBanner {
                message: format!("Instalando música {song_id} recebida do Paradiddle Studio Web..."),
                kind: LogKind::Info,
            });
            app.trigger_install_community_song(&cc.egui_ctx, song_id);
        }

        app
    }

    fn trigger_usb_refresh(&mut self, ctx: &egui::Context) {
        if self.usb_poll_in_flight {
            return;
        }
        self.usb_poll_in_flight = true;
        self.last_usb_poll = Instant::now();
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        thread::spawn(move || {
            let status = detect_quest_status();
            let _ = tx.send(WorkerEvent::UsbStatus(status));
            ctx.request_repaint();
        });
    }

    fn trigger_community_refresh(&mut self, ctx: &egui::Context) {
        if self.community_loading {
            return;
        }
        self.community_loading = true;
        self.community_error = None;
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        thread::spawn(move || {
            let res = fetch_community_songs();
            let covers_to_decode: Vec<(String, String)> = match &res {
                Ok(songs) => songs
                    .iter()
                    .filter(|s| !s.cover_data_url.is_empty())
                    .map(|s| (s.id.clone(), s.cover_data_url.clone()))
                    .collect(),
                Err(_) => Vec::new(),
            };
            let _ = tx.send(WorkerEvent::CommunityLoaded(res));
            ctx.request_repaint();

            // Decode cover thumbnails in background so UI never stutters
            for (song_id, data_url) in covers_to_decode {
                if let Some((width, height, rgba)) = decode_cover_rgba(&data_url, 260) {
                    let _ = tx.send(WorkerEvent::CoverDecoded {
                        song_id,
                        width,
                        height,
                        rgba,
                    });
                    ctx.request_repaint();
                }
            }
        });
    }

    fn trigger_installed_refresh(&mut self, ctx: &egui::Context) {
        if self.installed_loading {
            return;
        }
        self.installed_loading = true;
        self.installed_error = None;
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        thread::spawn(move || {
            let res = list_quest_songs();
            let _ = tx.send(WorkerEvent::InstalledSongsLoaded(res));
            ctx.request_repaint();
        });
    }

    fn trigger_install_adb(&mut self, ctx: &egui::Context) {
        if self.adb_installing {
            return;
        }
        self.adb_installing = true;
        self.log_banner = Some(LogBanner {
            message: "Baixando Android Platform-Tools oficial do Google...".to_string(),
            kind: LogKind::Info,
        });
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        thread::spawn(move || {
            let res = download_official_adb(|msg| {
                let _ = tx.send(WorkerEvent::StatusLog(LogKind::Info, msg.to_string()));
                ctx.request_repaint();
            })
            .map(|_| ());
            let _ = tx.send(WorkerEvent::AdbInstallFinished(res));
            ctx.request_repaint();
        });
    }

    fn trigger_install_community_song(&mut self, ctx: &egui::Context, song_id: String) {
        if self.installing_song_ids.contains(&song_id) {
            return;
        }
        self.installing_song_ids.insert(song_id.clone());
        let mode = self.target_mode;
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        thread::spawn(move || {
            let res = install_community_song(&song_id, mode, |msg| {
                let _ = tx.send(WorkerEvent::StatusLog(LogKind::Info, msg.to_string()));
                ctx.request_repaint();
            })
            .map(|(folder, path)| format!("Instalado com sucesso: {folder} → {path}"));
            let _ = tx.send(WorkerEvent::InstallFinished {
                song_id: Some(song_id),
                result: res,
            });
            ctx.request_repaint();
        });
    }

    fn trigger_install_local(&mut self, ctx: &egui::Context, path: PathBuf) {
        if self.local_busy {
            return;
        }
        self.local_busy = true;
        let mode = self.target_mode;
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        thread::spawn(move || {
            let res = install_local_path(&path, mode, |msg| {
                let _ = tx.send(WorkerEvent::StatusLog(LogKind::Info, msg.to_string()));
                ctx.request_repaint();
            })
            .map(|(folder, dest)| format!("Enviado com sucesso: {folder} → {dest}"));
            let _ = tx.send(WorkerEvent::InstallFinished {
                song_id: None,
                result: res,
            });
            ctx.request_repaint();
        });
    }

    fn trigger_delete_quest_song(&mut self, ctx: &egui::Context, folder: String) {
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        self.log_banner = Some(LogBanner {
            message: format!("Removendo \"{folder}\" do Meta Quest..."),
            kind: LogKind::Info,
        });
        thread::spawn(move || {
            let res = delete_quest_song(&folder).map(|()| folder);
            let _ = tx.send(WorkerEvent::SongDeleted(res));
            ctx.request_repaint();
        });
    }

    fn process_worker_events(&mut self, ctx: &egui::Context) {
        while let Ok(ev) = self.rx.try_recv() {
            match ev {
                WorkerEvent::UsbStatus(st) => {
                    self.usb_poll_in_flight = false;
                    let was_connected = self.quest_status.state == UsbState::Connected;
                    let now_connected = st.state == UsbState::Connected;
                    self.quest_status = st;
                    if !was_connected && now_connected && self.tab == AppTab::Installed {
                        self.trigger_installed_refresh(ctx);
                    }
                }
                WorkerEvent::CommunityLoaded(res) => {
                    self.community_loading = false;
                    match res {
                        Ok(songs) => {
                            self.community_songs = songs;
                            self.community_error = None;
                        }
                        Err(e) => {
                            self.community_error = Some(e);
                        }
                    }
                }
                WorkerEvent::CoverDecoded {
                    song_id,
                    width,
                    height,
                    rgba,
                } => {
                    let img = ColorImage::from_rgba_unmultiplied([width, height], &rgba);
                    let tex = ctx.load_texture(
                        format!("cover_{song_id}"),
                        img,
                        TextureOptions::LINEAR,
                    );
                    self.cover_textures.insert(song_id, tex);
                }
                WorkerEvent::InstalledSongsLoaded(res) => {
                    self.installed_loading = false;
                    match res {
                        Ok((connected, songs)) => {
                            self.installed_connected = connected;
                            self.installed_songs = songs;
                            self.installed_error = None;
                        }
                        Err(e) => {
                            self.installed_error = Some(e);
                        }
                    }
                }
                WorkerEvent::StatusLog(kind, message) => {
                    self.log_banner = Some(LogBanner { message, kind });
                }
                WorkerEvent::InstallFinished { song_id, result } => {
                    if let Some(id) = song_id {
                        self.installing_song_ids.remove(&id);
                    } else {
                        self.local_busy = false;
                    }
                    match result {
                        Ok(msg) => {
                            self.log_banner = Some(LogBanner {
                                message: msg,
                                kind: LogKind::Success,
                            });
                            if self.tab == AppTab::Installed {
                                self.trigger_installed_refresh(ctx);
                            }
                        }
                        Err(err) => {
                            self.log_banner = Some(LogBanner {
                                message: format!("Erro: {err}"),
                                kind: LogKind::Error,
                            });
                        }
                    }
                }
                WorkerEvent::AdbInstallFinished(res) => {
                    self.adb_installing = false;
                    match res {
                        Ok(()) => {
                            self.log_banner = Some(LogBanner {
                                message: "ADB oficial instalado com sucesso!".to_string(),
                                kind: LogKind::Success,
                            });
                            self.trigger_usb_refresh(ctx);
                        }
                        Err(e) => {
                            self.log_banner = Some(LogBanner {
                                message: format!("Erro ao baixar ADB: {e}"),
                                kind: LogKind::Error,
                            });
                        }
                    }
                }
                WorkerEvent::SongDeleted(res) => {
                    self.confirm_delete_folder = None;
                    match res {
                        Ok(folder) => {
                            self.log_banner = Some(LogBanner {
                                message: format!("Removida do Meta Quest: {folder}"),
                                kind: LogKind::Success,
                            });
                            self.trigger_installed_refresh(ctx);
                        }
                        Err(e) => {
                            self.log_banner = Some(LogBanner {
                                message: format!("Erro ao remover: {e}"),
                                kind: LogKind::Error,
                            });
                        }
                    }
                }
            }
        }
    }

    fn render_topbar(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("topbar")
            .frame(
                Frame::new()
                    .fill(BG_SURFACE)
                    .inner_margin(Margin::symmetric(16, 10))
                    .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE)),
            )
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    // Brand icon + title
                    draw_brand_icon(ui, 20.0);
                    ui.add_space(4.0);
                    ui.label(
                        RichText::new("Paradiddle")
                            .size(14.0)
                            .strong()
                            .color(TEXT_PRIMARY),
                    );
                    ui.label(
                        RichText::new("Quest 2 / 3 Sync")
                            .size(12.5)
                            .color(TEXT_MUTED),
                    );
                    ui.add_space(4.0);
                    Frame::new()
                        .fill(Color32::from_rgba_premultiplied(255, 77, 46, 30))
                        .stroke(Stroke::new(1.0_f32, Color32::from_rgba_premultiplied(255, 77, 46, 75)))
                        .corner_radius(CornerRadius::same(4))
                        .inner_margin(Margin::symmetric(5, 1))
                        .show(ui, |ui| {
                            ui.label(RichText::new("RUST NATIVO").size(9.5).strong().color(Color32::from_rgb(255, 130, 108)));
                        });

                    ui.add_space(16.0);

                    // Segmented Tabs
                    Frame::new()
                        .fill(BG_ROOT)
                        .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE))
                        .corner_radius(CornerRadius::same(7))
                        .inner_margin(Margin::same(3))
                        .show(ui, |ui| {
                            ui.horizontal(|ui| {
                                ui.spacing_mut().item_spacing.x = 4.0;
                                for (tab, label) in [
                                    (AppTab::Community, "Comunidade"),
                                    (AppTab::LocalDrop, "Enviar ZIP / Pasta"),
                                    (AppTab::Installed, "Instaladas no Quest"),
                                ] {
                                    let active = self.tab == tab;
                                    let btn = egui::Button::new(
                                        RichText::new(label)
                                            .size(11.5)
                                            .strong()
                                            .color(if active { BG_ROOT } else { TEXT_SECONDARY }),
                                    )
                                    .fill(if active { TEXT_PRIMARY } else { Color32::TRANSPARENT })
                                    .stroke(Stroke::NONE)
                                    .corner_radius(CornerRadius::same(5))
                                    .min_size(Vec2::new(0.0, 24.0));
                                    if ui.add(btn).clicked() {
                                        self.tab = tab;
                                        if tab == AppTab::Installed {
                                            self.trigger_installed_refresh(ctx);
                                        }
                                    }
                                }
                            });
                        });

                    // Right-aligned target selector + Open Web button
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        let web_btn = ghost_button("Abrir Studio Web");
                        if ui.add(web_btn).clicked() {
                            let _ = open::that(STUDIO_WEB_URL);
                        }

                        egui::ComboBox::from_id_salt("target_mode_combo")
                            .selected_text(
                                RichText::new(format!("Destino: {}", self.target_mode.label()))
                                    .size(11.5)
                                    .color(TEXT_PRIMARY),
                            )
                            .width(230.0)
                            .show_ui(ui, |ui| {
                                ui.selectable_value(
                                    &mut self.target_mode,
                                    TargetMode::Quest,
                                    TargetMode::Quest.label(),
                                );
                                ui.selectable_value(
                                    &mut self.target_mode,
                                    TargetMode::Pcvr,
                                    TargetMode::Pcvr.label(),
                                );
                            });
                    });
                });
            });
    }

    fn render_usb_and_log_bars(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("usb_banner")
            .frame(
                Frame::new()
                    .fill(BG_SURFACE)
                    .inner_margin(Margin::symmetric(16, 9))
                    .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE)),
            )
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    let (dot_color, title, sub) = match &self.quest_status.state {
                        UsbState::Checking => (
                            TEXT_MUTED,
                            "Procurando Meta Quest 2 / 3 via USB...".to_string(),
                            "Plugue o headset no cabo USB-C com o Modo Desenvolvedor ativado."
                                .to_string(),
                        ),
                        UsbState::NoAdb => (
                            RED,
                            "ADB não encontrado neste computador".to_string(),
                            "Clique em 'Baixar ADB Oficial (1 clique)' para configurar o envio USB ao Meta Quest 2 / 3 automaticamente.".to_string(),
                        ),
                        UsbState::Connected => {
                            let dev = self.quest_status.active_device.as_ref();
                            let model = dev.map(|d| d.model.as_str()).unwrap_or("Meta Quest");
                            let serial = dev.map(|d| d.serial.as_str()).unwrap_or("");
                            (
                                GREEN,
                                format!("{model} conectado via USB"),
                                format!("Pronto para instalar músicas direto em {QUEST_REMOTE_SONGS} ({serial})"),
                            )
                        }
                        UsbState::Unauthorized => (
                            AMBER,
                            "Meta Quest detectado — aguardando permissão USB".to_string(),
                            "Coloque o headset e clique em 'Permitir depuração USB (Sempre permitir)' no visor.".to_string(),
                        ),
                        UsbState::Disconnected => (
                            TEXT_MUTED,
                            "Nenhum Meta Quest 2 / 3 conectado".to_string(),
                            "Conecte o Quest 2, Quest 3 ou Quest 3S via cabo USB-C (ou troque o destino para PCVR).".to_string(),
                        ),
                        UsbState::Error(err) => (
                            RED,
                            "Erro ao verificar USB".to_string(),
                            err.clone(),
                        ),
                    };

                    // Glowing status dot
                    let (rect, _) = ui.allocate_exact_size(Vec2::splat(14.0), Sense::hover());
                    if self.quest_status.state == UsbState::Connected {
                        ui.painter().circle_filled(
                            rect.center(),
                            6.8,
                            Color32::from_rgba_premultiplied(34, 197, 94, 55),
                        );
                    }
                    ui.painter().circle_filled(rect.center(), 4.5, dot_color);

                    ui.add_space(4.0);
                    ui.vertical(|ui| {
                        ui.spacing_mut().item_spacing.y = 1.5;
                        ui.label(RichText::new(title).size(12.5).strong().color(TEXT_PRIMARY));
                        ui.label(RichText::new(sub).size(11.0).color(TEXT_SECONDARY));
                    });

                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui.add(ghost_button("Verificar USB")).clicked() {
                            self.trigger_usb_refresh(ctx);
                        }
                        if !self.quest_status.adb_installed {
                            let label = if self.adb_installing {
                                "Baixando ADB..."
                            } else {
                                "Baixar ADB Oficial (1 clique)"
                            };
                            let btn = primary_button(label);
                            if ui.add_enabled(!self.adb_installing, btn).clicked() {
                                self.trigger_install_adb(ctx);
                            }
                        }
                    });
                });
            });

        // Transfer Progress / Feedback Banner
        if let Some(banner) = self.log_banner.clone() {
            let (bg, fg) = match banner.kind {
                LogKind::Info => (BG_ELEVATED, TEXT_PRIMARY),
                LogKind::Success => (
                    Color32::from_rgb(16, 40, 26),
                    Color32::from_rgb(134, 239, 172),
                ),
                LogKind::Error => (
                    Color32::from_rgb(48, 18, 22),
                    Color32::from_rgb(252, 165, 165),
                ),
            };
            egui::TopBottomPanel::top("log_bar")
                .frame(
                    Frame::new()
                        .fill(bg)
                        .inner_margin(Margin::symmetric(16, 7))
                        .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE)),
                )
                .show(ctx, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(RichText::new(&banner.message).monospace().size(11.5).color(fg));
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            if ui
                                .add(
                                    egui::Button::new(RichText::new("×").size(14.0).color(fg))
                                        .fill(Color32::TRANSPARENT)
                                        .stroke(Stroke::NONE),
                                )
                                .clicked()
                            {
                                self.log_banner = None;
                            }
                        });
                    });
                });
        }
    }

    fn render_community_tab(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        ui.horizontal(|ui| {
            let search = egui::TextEdit::singleline(&mut self.search_query)
                .hint_text("Buscar música, banda, álbum ou criador na comunidade...")
                .desired_width((ui.available_width() - 120.0).clamp(240.0, 480.0))
                .margin(Margin::symmetric(10, 7));
            ui.add(search);

            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let label = if self.community_loading {
                    "Atualizando..."
                } else {
                    "Atualizar"
                };
                if ui
                    .add_enabled(!self.community_loading, ghost_button(label))
                    .clicked()
                {
                    self.trigger_community_refresh(ctx);
                }
            });
        });

        ui.add_space(12.0);

        if let Some(err) = &self.community_error {
            empty_card(ui, &format!("Erro ao carregar comunidade: {err}"));
            return;
        }

        if self.community_loading && self.community_songs.is_empty() {
            empty_card(ui, "Carregando catálogo da comunidade Paradiddle Studio...");
            return;
        }

        let q = self.search_query.trim().to_lowercase();
        let filtered: Vec<CommunitySong> = self
            .community_songs
            .iter()
            .filter(|s| {
                if q.is_empty() {
                    return true;
                }
                s.title.to_lowercase().contains(&q)
                    || s.artist.to_lowercase().contains(&q)
                    || s.album.to_lowercase().contains(&q)
                    || s.author_name.to_lowercase().contains(&q)
            })
            .cloned()
            .collect();

        if filtered.is_empty() {
            empty_card(
                ui,
                "Nenhuma música encontrada. Publique no Paradiddle Studio Web ou use a aba 'Enviar ZIP / Pasta'.",
            );
            return;
        }

        let avail_w = ui.available_width();
        let gap = 12.0;
        let cols = ((avail_w + gap) / 245.0).floor().max(1.0) as usize;
        let card_w = ((avail_w - gap * (cols.saturating_sub(1) as f32)) / (cols as f32)).floor();

        let mut song_to_install: Option<String> = None;

        egui::ScrollArea::vertical()
            .auto_shrink([false, false])
            .show(ui, |ui| {
                for row in filtered.chunks(cols) {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = gap;
                        for song in row {
                            let is_installing = self.installing_song_ids.contains(&song.id);
                            Frame::new()
                                .fill(BG_SURFACE)
                                .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE))
                                .corner_radius(CornerRadius::same(10))
                                .show(ui, |ui| {
                                    ui.set_width(card_w - 2.0);
                                    ui.vertical(|ui| {
                                        ui.spacing_mut().item_spacing.y = 0.0;

                                        // Square cover art
                                        let cover_size = card_w - 2.0;
                                        let (cover_rect, _) = ui.allocate_exact_size(
                                            Vec2::splat(cover_size),
                                            Sense::hover(),
                                        );
                                        if let Some(tex) = self.cover_textures.get(&song.id) {
                                            ui.painter().image(
                                                tex.id(),
                                                cover_rect,
                                                egui::Rect::from_min_max(
                                                    egui::pos2(0.0, 0.0),
                                                    egui::pos2(1.0, 1.0),
                                                ),
                                                Color32::WHITE,
                                            );
                                        } else {
                                            draw_placeholder_vinyl(ui.painter(), cover_rect);
                                        }

                                        // Card details
                                        Frame::new()
                                            .inner_margin(Margin::same(12))
                                            .show(ui, |ui| {
                                                ui.set_width(cover_size - 24.0);
                                                ui.spacing_mut().item_spacing.y = 4.0;

                                                ui.add(
                                                    egui::Label::new(
                                                        RichText::new(&song.title)
                                                            .size(13.0)
                                                            .strong()
                                                            .color(TEXT_PRIMARY),
                                                    )
                                                    .truncate(),
                                                );

                                                let sub_text = if song.album.is_empty() {
                                                    song.artist.clone()
                                                } else {
                                                    format!("{} · {}", song.artist, song.album)
                                                };
                                                ui.add(
                                                    egui::Label::new(
                                                        RichText::new(sub_text)
                                                            .size(11.0)
                                                            .color(TEXT_SECONDARY),
                                                    )
                                                    .truncate(),
                                                );

                                                let diffs = song.difficulties.join(" · ");
                                                let meta_line = if song.rating_count > 0 {
                                                    format!(
                                                        "★ {:.1} · {} dl · {}",
                                                        song.rating_avg, song.downloads, diffs
                                                    )
                                                } else {
                                                    format!("{} downloads · {}", song.downloads, diffs)
                                                };
                                                ui.add(
                                                    egui::Label::new(
                                                        RichText::new(meta_line)
                                                            .monospace()
                                                            .size(10.0)
                                                            .color(TEXT_MUTED),
                                                    )
                                                    .truncate(),
                                                );

                                                ui.add_space(6.0);

                                                let btn_label = if is_installing {
                                                    "Enviando..."
                                                } else if self.target_mode == TargetMode::Pcvr {
                                                    "Instalar no PCVR"
                                                } else {
                                                    "Enviar para Quest 2 / 3"
                                                };
                                                let btn = accent_button(btn_label)
                                                    .min_size(Vec2::new(ui.available_width(), 30.0));
                                                if ui.add_enabled(!is_installing, btn).clicked() {
                                                    song_to_install = Some(song.id.clone());
                                                }
                                            });
                                    });
                                });
                        }
                    });
                    ui.add_space(gap);
                }
            });

        if let Some(id) = song_to_install {
            self.trigger_install_community_song(ctx, id);
        }
    }

    fn render_local_drop_tab(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        let is_hovering = ctx.input(|i| !i.raw.hovered_files.is_empty());
        let border_color = if is_hovering { ACCENT } else { BORDER_STRONG };
        let fill_color = if is_hovering {
            Color32::from_rgba_premultiplied(255, 77, 46, 16)
        } else {
            BG_SURFACE
        };

        Frame::new()
            .fill(fill_color)
            .stroke(Stroke::new(1.5_f32, border_color))
            .corner_radius(CornerRadius::same(12))
            .inner_margin(Margin::same(32))
            .show(ui, |ui| {
                ui.set_min_size(Vec2::new(
                    ui.available_width(),
                    (ui.available_height() - 8.0).max(320.0),
                ));
                ui.with_layout(Layout::top_down(Align::Center), |ui| {
                    ui.add_space((ui.available_height() * 0.25).max(32.0));
                    ui.label(
                        RichText::new(if is_hovering {
                            "Solte o arquivo agora para instalar!"
                        } else {
                            "Arraste um arquivo .zip, pasta de música ou .rlrr aqui"
                        })
                        .size(16.5)
                        .strong()
                        .color(TEXT_PRIMARY),
                    );
                    ui.add_space(8.0);
                    ui.label(
                        RichText::new(format!(
                            "Exportou um .zip completo com stems OGG do Paradiddle Studio? Solte nesta janela para enviar direto para {} ({}).",
                            if self.target_mode == TargetMode::Pcvr {
                                "Documents/Paradiddle/Songs"
                            } else {
                                QUEST_REMOTE_SONGS
                            },
                            self.target_mode.label()
                        ))
                        .size(12.0)
                        .color(TEXT_SECONDARY),
                    );
                    ui.add_space(18.0);

                    ui.horizontal(|ui| {
                        let pick_file = primary_button(if self.local_busy {
                            "Enviando..."
                        } else {
                            "Escolher .zip / .rlrr"
                        })
                        .min_size(Vec2::new(155.0, 32.0));

                        if ui.add_enabled(!self.local_busy, pick_file).clicked() {
                            if let Some(path) = rfd::FileDialog::new()
                                .add_filter("Paradiddle (.zip, .rlrr)", &["zip", "rlrr"])
                                .pick_file()
                            {
                                self.trigger_install_local(ctx, path);
                            }
                        }

                        ui.add_space(8.0);

                        let pick_folder =
                            ghost_button("Escolher Pasta da Música").min_size(Vec2::new(165.0, 32.0));
                        if ui.add_enabled(!self.local_busy, pick_folder).clicked() {
                            if let Some(path) = rfd::FileDialog::new().pick_folder() {
                                self.trigger_install_local(ctx, path);
                            }
                        }
                    });
                });
            });
    }

    fn render_installed_tab(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        ui.horizontal(|ui| {
            ui.label(
                RichText::new(format!("Pasta no headset: {QUEST_REMOTE_SONGS}"))
                    .monospace()
                    .size(12.0)
                    .color(TEXT_SECONDARY),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let label = if self.installed_loading {
                    "Lendo Quest..."
                } else {
                    "Atualizar Lista do Quest"
                };
                if ui
                    .add_enabled(!self.installed_loading, ghost_button(label))
                    .clicked()
                {
                    self.trigger_installed_refresh(ctx);
                }
            });
        });

        ui.add_space(12.0);

        if let Some(err) = &self.installed_error {
            empty_card(ui, &format!("Erro: {err}"));
            return;
        }
        if self.installed_loading && self.installed_songs.is_empty() {
            empty_card(ui, "Lendo /sdcard/Paradiddle/Songs no Meta Quest 2 / 3...");
            return;
        }
        if !self.installed_connected {
            empty_card(
                ui,
                "Conecte seu Meta Quest 2, Quest 3 ou Quest 3S via cabo USB-C para listar as músicas instaladas.",
            );
            return;
        }
        if self.installed_songs.is_empty() {
            empty_card(
                ui,
                "Nenhuma música customizada encontrada ainda em /sdcard/Paradiddle/Songs.",
            );
            return;
        }

        let mut delete_now: Option<String> = None;
        let songs_snapshot = self.installed_songs.clone();

        egui::ScrollArea::vertical()
            .auto_shrink([false, false])
            .show(ui, |ui| {
                for folder in songs_snapshot {
                    let is_confirming = self.confirm_delete_folder.as_deref() == Some(folder.as_str());
                    Frame::new()
                        .fill(BG_SURFACE)
                        .stroke(Stroke::new(
                            1.0_f32,
                            if is_confirming {
                                Color32::from_rgba_premultiplied(239, 68, 68, 120)
                            } else {
                                BORDER_SUBTLE
                            },
                        ))
                        .corner_radius(CornerRadius::same(8))
                        .inner_margin(Margin::symmetric(14, 10))
                        .show(ui, |ui| {
                            ui.set_width(ui.available_width());
                            ui.horizontal(|ui| {
                                ui.label(RichText::new(&folder).size(12.5).color(TEXT_PRIMARY));
                                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                    if is_confirming {
                                        if ui.add(ghost_button("Cancelar")).clicked() {
                                            self.confirm_delete_folder = None;
                                        }
                                        let confirm_btn = egui::Button::new(
                                            RichText::new("Confirmar remoção")
                                                .size(11.0)
                                                .strong()
                                                .color(Color32::WHITE),
                                        )
                                        .fill(RED)
                                        .corner_radius(CornerRadius::same(6));
                                        if ui.add(confirm_btn).clicked() {
                                            delete_now = Some(folder.clone());
                                        }
                                    } else if ui.add(ghost_button("Remover")).clicked() {
                                        self.confirm_delete_folder = Some(folder.clone());
                                    }
                                });
                            });
                        });
                    ui.add_space(6.0);
                }
            });

        if let Some(folder) = delete_now {
            self.trigger_delete_quest_song(ctx, folder);
        }
    }
}

impl eframe::App for QuestSyncApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.process_worker_events(ctx);

        // Background USB auto-poll every 3.5s
        if self.last_usb_poll.elapsed() >= Duration::from_millis(3500) {
            self.trigger_usb_refresh(ctx);
        }
        ctx.request_repaint_after(Duration::from_millis(1200));

        // Global drag & drop support anywhere in the app window!
        let dropped: Vec<PathBuf> = ctx.input(|i| {
            i.raw
                .dropped_files
                .iter()
                .filter_map(|f| f.path.clone())
                .collect()
        });
        if let Some(first_path) = dropped.into_iter().next() {
            self.tab = AppTab::LocalDrop;
            self.trigger_install_local(ctx, first_path);
        }

        self.render_topbar(ctx);
        self.render_usb_and_log_bars(ctx);

        egui::CentralPanel::default()
            .frame(Frame::new().fill(BG_ROOT).inner_margin(Margin::same(16)))
            .show(ctx, |ui| match self.tab {
                AppTab::Community => self.render_community_tab(ui, ctx),
                AppTab::LocalDrop => self.render_local_drop_tab(ui, ctx),
                AppTab::Installed => self.render_installed_tab(ui, ctx),
            });
    }
}

fn apply_matte_studio_style(ctx: &egui::Context) {
    let mut visuals = egui::Visuals::dark();
    visuals.panel_fill = BG_ROOT;
    visuals.window_fill = BG_SURFACE;
    visuals.extreme_bg_color = BG_ROOT;
    visuals.faint_bg_color = BG_SURFACE;
    visuals.widgets.noninteractive.bg_fill = BG_SURFACE;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0_f32, BORDER_SUBTLE);
    visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, TEXT_PRIMARY);
    visuals.widgets.inactive.bg_fill = BG_ELEVATED;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0_f32, BORDER_SUBTLE);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, TEXT_PRIMARY);
    visuals.widgets.hovered.bg_fill = BG_HOVER;
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, BORDER_STRONG);
    visuals.widgets.active.bg_fill = BG_HOVER;
    visuals.selection.bg_fill = Color32::from_rgba_premultiplied(255, 77, 46, 65);
    visuals.selection.stroke = Stroke::new(1.0_f32, ACCENT);
    ctx.set_visuals(visuals);
}

fn primary_button(label: &str) -> egui::Button<'_> {
    egui::Button::new(RichText::new(label).size(11.5).strong().color(BG_ROOT))
        .fill(TEXT_PRIMARY)
        .stroke(Stroke::NONE)
        .corner_radius(CornerRadius::same(6))
        .min_size(Vec2::new(0.0, 28.0))
}

fn accent_button(label: &str) -> egui::Button<'_> {
    egui::Button::new(RichText::new(label).size(11.5).strong().color(Color32::WHITE))
        .fill(ACCENT)
        .stroke(Stroke::new(1.0_f32, ACCENT_HOVER))
        .corner_radius(CornerRadius::same(6))
        .min_size(Vec2::new(0.0, 28.0))
}

fn ghost_button(label: &str) -> egui::Button<'_> {
    egui::Button::new(RichText::new(label).size(11.5).color(TEXT_PRIMARY))
        .fill(BG_ELEVATED)
        .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE))
        .corner_radius(CornerRadius::same(6))
        .min_size(Vec2::new(0.0, 28.0))
}

fn empty_card(ui: &mut egui::Ui, msg: &str) {
    Frame::new()
        .fill(BG_SURFACE)
        .stroke(Stroke::new(1.0_f32, BORDER_SUBTLE))
        .corner_radius(CornerRadius::same(10))
        .inner_margin(Margin::symmetric(24, 34))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.centered_and_justified(|ui| {
                ui.label(RichText::new(msg).size(12.5).color(TEXT_MUTED));
            });
        });
}

fn draw_brand_icon(ui: &mut egui::Ui, size: f32) {
    let (rect, _) = ui.allocate_exact_size(Vec2::splat(size), Sense::hover());
    let p = ui.painter();
    let c = rect.center();
    let r = size * 0.44;
    p.circle_stroke(c, r, Stroke::new(1.75_f32, TEXT_PRIMARY));
    let off = r * 0.56;
    let stick_color = Color32::from_rgba_premultiplied(244, 244, 245, 110);
    p.line_segment(
        [egui::pos2(c.x - off, c.y - off), egui::pos2(c.x + off, c.y + off)],
        Stroke::new(1.3_f32, stick_color),
    );
    p.line_segment(
        [egui::pos2(c.x + off, c.y - off), egui::pos2(c.x - off, c.y + off)],
        Stroke::new(1.3_f32, stick_color),
    );
    p.circle_filled(c, size * 0.16, ACCENT);
}

fn draw_placeholder_vinyl(painter: &egui::Painter, rect: egui::Rect) {
    painter.rect_filled(rect, CornerRadius::ZERO, BG_ROOT);
    let c = rect.center();
    let r = rect.width().min(rect.height()) * 0.36;
    painter.circle_filled(c, r, Color32::from_rgb(13, 13, 17));
    painter.circle_stroke(c, r, Stroke::new(1.5_f32, BORDER_STRONG));
    painter.circle_stroke(c, r * 0.72, Stroke::new(1.0_f32, BORDER_SUBTLE));
    painter.circle_stroke(c, r * 0.52, Stroke::new(1.0_f32, BORDER_SUBTLE));
    painter.circle_filled(c, r * 0.28, ACCENT);
    painter.circle_filled(c, r * 0.08, BG_ROOT);
}
