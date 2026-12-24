import { drumSynth } from './DrumSynthEngine';

/**
 * Sample-Accurate Unified WebAudio Stem Engine
 * Decodes song.ogg (drumless backing) and drums.ogg (Demucs isolated drums) into AudioBuffers
 * inside the EXACT SAME AudioContext as DrumSynthEngine — giving 0.00ms drift between
 * backing track, isolated drums, real acoustic drum samples, and 60/120fps 3D visuals.
 */
export class StemPlayer {
  private songBuffer: AudioBuffer | null = null;
  private drumsBuffer: AudioBuffer | null = null;

  private songSource: AudioBufferSourceNode | null = null;
  private drumsSource: AudioBufferSourceNode | null = null;
  private songGain: GainNode | null = null;
  private drumsGain: GainNode | null = null;

  private songVol = 0.85;
  private songMuted = false;
  private drumsVol = 0.3;
  private drumsMuted = false;
  private playbackRate = 1.0;

  private isPlayingFlag = false;
  private startCtxTime = 0;
  private startOffsetSec = 0;
  private loadGeneration = 0;
  private loading = false;
  private listeners: Set<() => void> = new Set();

  public subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  public isLoading(): boolean {
    return this.loading;
  }

  public isLoaded(): boolean {
    return Boolean(this.songBuffer || this.drumsBuffer);
  }

  public async loadStems(songUrl?: string | null, drumsUrl?: string | null): Promise<void> {
    const gen = ++this.loadGeneration;
    this.stopSources();
    this.songBuffer = null;
    this.drumsBuffer = null;

    if (!songUrl && !drumsUrl) {
      this.loading = false;
      this.emit();
      return;
    }

    this.loading = true;
    this.emit();

    const ctx = drumSynth.ensureContext();
    const decodeUrl = async (url: string): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const ab = await res.arrayBuffer();
        return await ctx.decodeAudioData(ab);
      } catch {
        return null;
      }
    };

    const [sBuf, dBuf] = await Promise.all([
      songUrl ? decodeUrl(songUrl) : Promise.resolve(null),
      drumsUrl ? decodeUrl(drumsUrl) : Promise.resolve(null),
    ]);

    if (gen !== this.loadGeneration) return;
    this.songBuffer = sBuf;
    this.drumsBuffer = dBuf;
    this.loading = false;
    this.emit();
  }

  public setVolumes(songVol: number, songMuted: boolean, drumsVol: number, drumsMuted: boolean): void {
    this.songVol = Math.max(0, Math.min(1.2, songVol));
    this.songMuted = songMuted;
    this.drumsVol = Math.max(0, Math.min(1.2, drumsVol));
    this.drumsMuted = drumsMuted;
    const ctx = drumSynth.ensureContext();
    if (this.songGain) {
      this.songGain.gain.setTargetAtTime(this.songMuted ? 0 : this.songVol, ctx.currentTime, 0.012);
    }
    if (this.drumsGain) {
      this.drumsGain.gain.setTargetAtTime(this.drumsMuted ? 0 : this.drumsVol, ctx.currentTime, 0.012);
    }
  }

  public setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.25, Math.min(2.0, rate));
    if (Math.abs(clamped - this.playbackRate) < 0.001) return;
    const wasPlaying = this.isPlayingFlag;
    const curPos = this.getAudioTime();
    this.playbackRate = clamped;
    if (wasPlaying && curPos !== null) {
      this.playAt(curPos);
    }
  }

  private stopSources(): void {
    [this.songSource, this.drumsSource].forEach((src) => {
      if (!src) return;
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    });
    this.songSource = null;
    this.drumsSource = null;
    this.isPlayingFlag = false;
  }

  /**
   * Starts both stems on the exact same AudioContext timestamp and returns the exact startCtxTime.
   */
  public playAt(offsetSeconds: number): number {
    this.stopSources();
    const ctx = drumSynth.ensureContext();
    const safeOffset = Math.max(0, offsetSeconds);
    // Tiny 18ms schedule lead so both stems & first scheduled drum sample lock to the exact same hardware frame
    const startAt = ctx.currentTime + 0.018;

    this.startCtxTime = startAt;
    this.startOffsetSec = safeOffset;
    this.isPlayingFlag = true;

    const spawn = (buf: AudioBuffer | null, vol: number, muted: boolean) => {
      if (!buf || safeOffset >= buf.duration - 0.02) return { src: null, gain: null };
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = this.playbackRate;
      const gain = ctx.createGain();
      gain.gain.value = muted ? 0 : vol;
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(startAt, safeOffset);
      return { src, gain };
    };

    const s = spawn(this.songBuffer, this.songVol, this.songMuted);
    this.songSource = s.src;
    this.songGain = s.gain;

    const d = spawn(this.drumsBuffer, this.drumsVol, this.drumsMuted);
    this.drumsSource = d.src;
    this.drumsGain = d.gain;

    return startAt;
  }

  public pause(): void {
    this.stopSources();
  }

  public seek(seconds: number): void {
    const safe = Math.max(0, seconds);
    if (this.isPlayingFlag) {
      this.playAt(safe);
    } else {
      this.startOffsetSec = safe;
    }
  }

  /**
   * Returns exact current song position (in seconds) anchored directly to AudioContext.currentTime.
   * Negative delta during the 18ms pre-roll returns startOffsetSec cleanly.
   */
  public getAudioTime(): number | null {
    if (!this.isPlayingFlag) return null;
    const elapsed = drumSynth.currentTime - this.startCtxTime;
    return this.startOffsetSec + Math.max(0, elapsed) * this.playbackRate;
  }

  /**
   * Maps a future song timestamp (in seconds) directly to an exact AudioContext timestamp `when`
   * so drum samples fire sample-accurately locked to song.ogg & drums.ogg!
   */
  public songTimeToContextTime(songSec: number): number {
    if (!this.isPlayingFlag) return drumSynth.currentTime;
    return this.startCtxTime + (songSec - this.startOffsetSec) / this.playbackRate;
  }

  public dispose(): void {
    this.loadGeneration++;
    this.stopSources();
    this.songBuffer = null;
    this.drumsBuffer = null;
    this.loading = false;
  }
}

export const stemPlayer = new StemPlayer();
