const DEFAULT_PARADIDDLE_KIT = [
  { name: "BP_HiHat_C_1", class: "BP_HiHat_C", location: [17.22353, -34.08699, 94.211975], rotation: [15.416171, 19.771341, 6.125736], scale: [1, 1, 1] },
  { name: "BP_Kick_C_1", class: "BP_Kick_C", location: [-69.758492, 60.319191, 34.294422], rotation: [-96.766594, 2.265444, 38.000126], scale: [1, 1, 1] },
  { name: "BP_Crash15_C_1", class: "BP_Crash15_C", location: [27.7938, -37.487892, 132.343323], rotation: [17.085356, 39.032425, -19.564053], scale: [1.000001, 1.000001, 1] },
  { name: "BP_Crash17_C_1", class: "BP_Crash17_C", location: [26.813931, 52.215088, 135.513931], rotation: [-10.405132, 44.075054, 25.513369], scale: [1, 1, 1] },
  { name: "BP_FloorTom_C_1", class: "BP_FloorTom_C", location: [-1.75137, 42.720551, 61.630424], rotation: [1.261108, 28.997799, 73.703827], scale: [1, 1, 1] },
  { name: "BP_Ride17_C_1", class: "BP_Ride17_C", location: [-14.226593, 61.129753, 105.472443], rotation: [-27.074295, 19.200071, 15.730481], scale: [1, 1, 1] },
  { name: "BP_Ride20_C_1", class: "BP_Ride20_C", location: [-13.356556, 77.818153, 138.67569], rotation: [18.895599, 42.784584, 101.073982], scale: [1, 1, 1] },
  { name: "BP_Snare_C_1", class: "BP_Snare_C", location: [17.106194, -1.370838, 68.553436], rotation: [3.194685, 15.114579, 1.082093], scale: [1, 1, 1] },
  { name: "BP_Tom1_C_1", class: "BP_Tom1_C", location: [40.340771, -2.559204, 95.154297], rotation: [-40.931034, 37.27087, -55.179005], scale: [1, 1, 1] },
  { name: "BP_Tom2_C_2", class: "BP_Tom2_C", location: [30.543972, 33.849445, 93.909325], rotation: [14.762558, 52.847816, 50.355915], scale: [1, 1, 1] }
];

const CANONICAL_TO_PARADIDDLE = {
  kick: "BP_Kick_C_1",
  snare: "BP_Snare_C_1",
  hihat: "BP_HiHat_C_1",
  hihat_open: "BP_HiHat_C_1",
  tom1: "BP_Tom1_C_1",
  tom2: "BP_Tom2_C_2",
  floortom: "BP_FloorTom_C_1",
  crash15: "BP_Crash15_C_1",
  crash17: "BP_Crash17_C_1",
  ride17: "BP_Ride17_C_1",
  ride20: "BP_Ride20_C_1"
};

function reduceDifficulty(events, difficulty) {
  if (difficulty === "Expert") return events;
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const lastTime = {};
  let lastHand = -1;
  const out = [];

  for (const ev of sorted) {
    const inst = ev.i;
    if (difficulty === "Hard") {
      if (ev.v < 56 && (inst === "snare" || inst === "hihat" || inst === "hihat_open")) continue;
      const gap = inst === "kick" ? 0.12 : 0.10;
      if (ev.t - (lastTime[inst] ?? -1) < gap) continue;
      lastTime[inst] = ev.t;
      out.push(ev);
    } else if (difficulty === "Medium") {
      if (ev.v < 66 && (inst === "snare" || inst === "hihat" || inst === "hihat_open")) continue;
      const gap = inst.startsWith("crash") ? 0.35 : inst === "snare" ? 0.20 : inst === "kick" ? 0.24 : 0.26;
      if (ev.t - (lastTime[inst] ?? -1) < gap) continue;
      if (inst !== "kick") {
        if (ev.t - lastHand < 0.14 && inst !== "snare" && !inst.startsWith("crash")) continue;
        lastHand = ev.t;
      }
      lastTime[inst] = ev.t;
      out.push(ev);
    } else {
      if ((inst === "tom1" || inst === "tom2" || inst === "floortom") && ev.v < 96) continue;
      const gap = inst.startsWith("crash") ? 0.85 : inst === "kick" ? 0.44 : inst === "snare" ? 0.40 : 0.52;
      if (ev.t - (lastTime[inst] ?? -1) < gap) continue;
      if (inst !== "kick") {
        if (ev.t - lastHand < 0.26 && inst !== "snare" && inst !== "crash15") continue;
        lastHand = ev.t;
      }
      lastTime[inst] = ev.t;
      out.push(ev);
    }
  }
  return out;
}

function buildRlrrJson(meta, chart, difficulty, audioFiles = {}) {
  const filtered = reduceDifficulty(chart.events || [], difficulty);
  const lastTime = filtered.length ? filtered[filtered.length - 1].t : 0;
  const length = Number(Math.max(meta.duration || 0, lastTime + 1).toFixed(4));
  const compMap = { Easy: 1, Medium: 2, Hard: 4, Expert: 5 };
  const songTracks = audioFiles && audioFiles.songTrack ? [audioFiles.songTrack] : [];
  const drumTracks = audioFiles && audioFiles.drumTrack ? [audioFiles.drumTrack] : [];
  const songPreview = audioFiles && audioFiles.previewTrack ? audioFiles.previewTrack : "";
  const coverImagePath = audioFiles && audioFiles.coverFileName ? audioFiles.coverFileName : "";

  return JSON.stringify(
    {
      version: 0.7,
      authoringTool: "Paradiddle Studio Quest Sync",
      recordingMetadata: {
        title: meta.title || "Untitled Song",
        description: meta.description || "Installed via Paradiddle Studio Quest Sync",
        coverImagePath,
        artist: meta.artist || "Unknown Artist",
        creator: meta.authorName || "Paradiddle Studio",
        length,
        complexity: compMap[difficulty] || meta.complexity || 3
      },
      audioFileData: {
        songTracks,
        drumTracks,
        songPreview,
        calibrationOffset: Math.round(chart.calibrationOffsetMs || 0)
      },
      instruments: DEFAULT_PARADIDDLE_KIT,
      events: filtered.map((ev) => ({
        name: CANONICAL_TO_PARADIDDLE[ev.i] || "BP_Snare_C_1",
        vel: Math.max(1, Math.min(127, Math.round(ev.v || 100))),
        loc: ev.l || 0,
        time: Math.max(0, Number(ev.t || 0)).toFixed(4)
      })),
      bpmEvents:
        Array.isArray(chart.bpmEvents) && chart.bpmEvents.length > 0
          ? chart.bpmEvents
          : [{ bpm: Number(meta.bpm || 120), time: 0 }]
    },
    null,
    4
  );
}

module.exports = { buildRlrrJson };
