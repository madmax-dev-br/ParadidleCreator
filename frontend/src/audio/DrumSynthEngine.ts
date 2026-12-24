import { CanonicalDrumId, DrumKitPreset } from '../types/paradiddle';
import { DRUM_PIECES, DRUM_PIECE_MAP } from '../utils/drumKitConfig';

type SampleBankName = 'pearl' | 'zeppelin';

/**
 * Studio Multi-Velocity Real Drum Sampler + TR-808 Synthesizer
 * - Real studio-recorded acoustic drums (AVL Black Pearl & Red Zeppelin, 3 velocity layers per piece)
 * - Zero-latency transient-trimmed FLAC samples decoded once into Web Audio AudioBuffers
 * - Micro-pitch humanization so rapid rolls & 16th hi-hats sound organic, never robotic
 * - True Hi-Hat Choke Group (closed hi-hat cleanly chokes ringing open hi-hat)
 * - Master bus compressor + punch EQ + studio convolution room reverb
 */
export class DrumSynthEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private dryBus: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private punchEqLow: BiquadFilterNode | null = null;
  private punchEqHigh: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private preset: DrumKitPreset = 'pearl';
  private volume = 0.88;
  private muted = false;
  private reverbWet = 0.16;

  private openHatVoices: Set<{ gain: GainNode; src?: AudioBufferSourceNode }> = new Set();
  private sampleBanks: Record<SampleBankName, Partial<Record<CanonicalDrumId, AudioBuffer[]>>> = {
    pearl: {},
    zeppelin: {},
  };
  private loadingPromises: Partial<Record<SampleBankName, Promise<void>>> = {};
  private loadedBanks: Set<SampleBankName> = new Set();
  private onLoadListeners: Set<() => void> = new Set();

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      // Subtle mastering tone-shaping EQ (engaged strongly in Metal Tight mode)
      this.punchEqLow = this.ctx.createBiquadFilter();
      this.punchEqLow.type = 'lowshelf';
      this.punchEqLow.frequency.value = 95;
      this.punchEqLow.gain.value = 1.5;

      this.punchEqHigh = this.ctx.createBiquadFilter();
      this.punchEqHigh.type = 'highshelf';
      this.punchEqHigh.frequency.value = 5200;
      this.punchEqHigh.gain.value = 1.2;

      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -9;
      compressor.knee.value = 12;
      compressor.ratio.value = 3.8;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.12;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;

      this.dryBus = this.ctx.createGain();
      this.dryBus.gain.value = 1.0;

      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = this.reverbWet;

      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = this.createStudioRoomIR(this.ctx, 0.95, 3.2);

      this.dryBus.connect(this.punchEqLow);
      this.reverbSend.connect(this.convolver);
      this.convolver.connect(this.punchEqLow);

      this.punchEqLow.connect(this.punchEqHigh);
      this.punchEqHigh.connect(compressor);
      compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx, 2.0);
      this.applyKitEq();
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public getOutputLatencySec(): number {
    if (!this.ctx) return 0;
    const base = typeof this.ctx.baseLatency === 'number' ? this.ctx.baseLatency : 0;
    const out = typeof this.ctx.outputLatency === 'number' ? this.ctx.outputLatency : 0;
    return Math.min(0.16, Math.max(0, base + out));
  }

  public get currentTime(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  public subscribeLoaded(cb: () => void): () => void {
    this.onLoadListeners.add(cb);
    return () => this.onLoadListeners.delete(cb);
  }

  public isKitLoaded(preset: DrumKitPreset = this.preset): boolean {
    if (preset === 'tr808') return true;
    const bank: SampleBankName = preset === 'zeppelin' ? 'zeppelin' : 'pearl';
    return this.loadedBanks.has(bank);
  }

  public async preloadKit(preset: DrumKitPreset = this.preset): Promise<void> {
    if (preset === 'tr808') return;
    const bank: SampleBankName = preset === 'zeppelin' ? 'zeppelin' : 'pearl';
    if (this.loadedBanks.has(bank)) return;
    if (this.loadingPromises[bank]) return this.loadingPromises[bank];

    const ctx = this.ensureContext();
    const promise = (async () => {
      const jobs: Promise<void>[] = [];
      for (const piece of DRUM_PIECES) {
        const layers: AudioBuffer[] = new Array(3);
        this.sampleBanks[bank][piece.id] = layers;
        for (let layer = 0; layer < 3; layer++) {
          const baseUrl = import.meta.env.BASE_URL || '/';
          const url = `${baseUrl}samples/${bank}/${piece.id}_${layer}.flac`;
          jobs.push(
            fetch(url)
              .then((r) => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.arrayBuffer();
              })
              .then((ab) => ctx.decodeAudioData(ab))
              .then((buf) => {
                layers[layer] = buf;
              })
              .catch(() => {
                // fallback handled gracefully during trigger
              }),
          );
        }
      }
      await Promise.all(jobs);
      this.loadedBanks.add(bank);
      this.onLoadListeners.forEach((fn) => fn());
    })();

    this.loadingPromises[bank] = promise;
    return promise;
  }

  public setPreset(preset: DrumKitPreset): void {
    this.preset = preset;
    this.applyKitEq();
    if (preset !== 'tr808') {
      void this.preloadKit(preset);
    }
  }

  public getPreset(): DrumKitPreset {
    return this.preset;
  }

  private applyKitEq(): void {
    if (!this.punchEqLow || !this.punchEqHigh || !this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.preset === 'metal') {
      this.punchEqLow.gain.setTargetAtTime(4.8, t, 0.02);
      this.punchEqHigh.gain.setTargetAtTime(5.2, t, 0.02);
    } else if (this.preset === 'zeppelin') {
      this.punchEqLow.gain.setTargetAtTime(3.2, t, 0.02);
      this.punchEqHigh.gain.setTargetAtTime(1.8, t, 0.02);
    } else if (this.preset === 'pearl') {
      this.punchEqLow.gain.setTargetAtTime(1.6, t, 0.02);
      this.punchEqHigh.gain.setTargetAtTime(1.5, t, 0.02);
    } else {
      this.punchEqLow.gain.setTargetAtTime(0, t, 0.02);
      this.punchEqHigh.gain.setTargetAtTime(0, t, 0.02);
    }
  }

  public setVolume(vol: number, muted: boolean): void {
    this.volume = Math.max(0, Math.min(1.5, vol));
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.01);
    }
  }

  public setReverb(wet: number): void {
    this.reverbWet = Math.max(0, Math.min(0.8, wet));
    if (this.reverbSend && this.ctx) {
      this.reverbSend.gain.setTargetAtTime(this.reverbWet, this.ctx.currentTime, 0.015);
    }
  }

  private createNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    return buffer;
  }

  private createStudioRoomIR(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const ir = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, decay);
        const white = Math.random() * 2 - 1;
        lp = lp * 0.66 + white * 0.34;
        data[i] = lp * env * 0.45;
      }
    }
    return ir;
  }

  private routeOutput(ctx: AudioContext, pan: number, reverbAmount: number): GainNode {
    const out = ctx.createGain();
    if (ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.85, Math.min(0.85, pan));
      out.connect(panner);
      panner.connect(this.dryBus!);
      if (reverbAmount > 0.001) {
        const send = ctx.createGain();
        send.gain.value = reverbAmount;
        panner.connect(send);
        send.connect(this.reverbSend!);
      }
    } else {
      out.connect(this.dryBus!);
    }
    return out;
  }

  private chokeOpenHiHat(time: number): void {
    this.openHatVoices.forEach((voice) => {
      try {
        voice.gain.gain.cancelScheduledValues(time);
        voice.gain.gain.setTargetAtTime(0.0001, time, 0.009);
        voice.src?.stop(time + 0.055);
      } catch {
        // already stopped
      }
    });
    this.openHatVoices.clear();
  }

  public triggerMetronome(accent: boolean, volume = 0.55, when?: number): void {
    const ctx = this.ensureContext();
    const t = Math.max(ctx.currentTime, when ?? ctx.currentTime);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1520 : 1020, t);
    osc.frequency.exponentialRampToValueAtTime(accent ? 960 : 660, t + 0.028);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(volume * (accent ? 0.38 : 0.24), t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.042);
    osc.connect(gain);
    gain.connect(this.dryBus!);
    osc.start(t);
    osc.stop(t + 0.05);
  }

  public trigger(instrument: CanonicalDrumId, velocity = 108, when?: number): void {
    const ctx = this.ensureContext();
    const t = Math.max(ctx.currentTime, when ?? ctx.currentTime);
    const spec = DRUM_PIECE_MAP[instrument];
    const pan = spec?.pan ?? 0;

    if (instrument === 'hihat') {
      this.chokeOpenHiHat(t);
    }

    // Use real studio-recorded AVL Drumkits samples when loaded
    if (this.preset !== 'tr808') {
      const bank: SampleBankName = this.preset === 'zeppelin' ? 'zeppelin' : 'pearl';
      const layers = this.sampleBanks[bank][instrument];
      if (layers && (layers[0] || layers[1] || layers[2])) {
        const layerIdx = velocity < 68 ? 0 : velocity < 104 ? 1 : 2;
        const buf = layers[layerIdx] || layers[2] || layers[1] || layers[0];
        if (buf) {
          this.playSampleBuffer(ctx, buf, instrument, velocity, pan, t);
          return;
        }
      } else {
        // Trigger background preload if not yet started
        void this.preloadKit(this.preset);
      }
    }

    // TR-808 mode or brief fallback before samples finish decoding
    this.playTR808Synth(ctx, instrument, velocity, pan, t);
  }

  private playSampleBuffer(
    ctx: AudioContext,
    buf: AudioBuffer,
    instrument: CanonicalDrumId,
    velocity: number,
    pan: number,
    t: number,
  ): void {
    const revSend =
      instrument === 'kick'
        ? 0.14
        : instrument === 'hihat'
          ? 0.18
          : instrument === 'snare'
            ? 0.42
            : 0.34;
    const bus = this.routeOutput(ctx, pan, revSend);

    const src = ctx.createBufferSource();
    src.buffer = buf;

    // Subtle acoustic pitch humanization (±1.1%) prevents robotic machine-gun sound on rapid hits
    const humanPitch = 1 + (Math.random() - 0.5) * 0.022;
    const metalTune =
      this.preset === 'metal'
        ? instrument === 'snare'
          ? 1.07
          : instrument === 'kick'
            ? 1.04
            : 1.02
        : 1.0;
    src.playbackRate.value = humanPitch * metalTune;

    // Musical velocity gain curve (since samples already have velocity layers, keep gain smooth)
    const norm = Math.max(0.15, Math.min(1.0, velocity / 127));
    const gainVal = (0.42 + Math.pow(norm, 1.15) * 0.72) * (instrument === 'kick' ? 1.12 : 1.0);

    const env = ctx.createGain();
    env.gain.setValueAtTime(gainVal, t);

    // Metal mode adds crisp beater attack boost on kick
    if (this.preset === 'metal' && instrument === 'kick') {
      const clickPeak = ctx.createBiquadFilter();
      clickPeak.type = 'peaking';
      clickPeak.frequency.value = 3800;
      clickPeak.Q.value = 1.4;
      clickPeak.gain.value = 6.5;
      src.connect(clickPeak);
      clickPeak.connect(env);
    } else {
      src.connect(env);
    }
    env.connect(bus);

    if (instrument === 'hihat_open') {
      const voice = { gain: env, src };
      this.openHatVoices.add(voice);
      src.onended = () => this.openHatVoices.delete(voice);
    }

    src.start(t);
  }

  private playTR808Synth(
    ctx: AudioContext,
    instrument: CanonicalDrumId,
    velocity: number,
    pan: number,
    t: number,
  ): void {
    const vel = Math.pow(Math.max(0.1, Math.min(1, velocity / 127)), 1.3);
    const bus = this.routeOutput(ctx, pan, instrument === 'kick' ? 0.06 : 0.22);

    if (instrument === 'kick') {
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(142, t);
      osc.frequency.exponentialRampToValueAtTime(45, t + 0.06);
      osc.frequency.exponentialRampToValueAtTime(38, t + 0.44);
      amp.gain.setValueAtTime(0.001, t);
      amp.gain.linearRampToValueAtTime(vel * 1.1, t + 0.002);
      amp.gain.exponentialRampToValueAtTime(0.0008, t + 0.48);
      osc.connect(amp);
      amp.connect(bus);
      osc.start(t);
      osc.stop(t + 0.5);
      return;
    }

    if (instrument === 'snare') {
      const body = ctx.createOscillator();
      body.type = 'triangle';
      body.frequency.setValueAtTime(220, t);
      body.frequency.exponentialRampToValueAtTime(175, t + 0.05);
      const bg = ctx.createGain();
      bg.gain.setValueAtTime(vel * 0.55, t);
      bg.gain.exponentialRampToValueAtTime(0.0008, t + 0.13);
      body.connect(bg);
      bg.connect(bus);
      body.start(t);
      body.stop(t + 0.15);

      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer!;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1600;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(vel * 0.65, t);
      ng.gain.exponentialRampToValueAtTime(0.0008, t + 0.18);
      noise.connect(hp);
      hp.connect(ng);
      ng.connect(bus);
      noise.start(t, Math.random() * 0.4);
      noise.stop(t + 0.2);
      return;
    }

    if (instrument === 'tom1' || instrument === 'tom2' || instrument === 'floortom') {
      const fMap = { tom1: [220, 155], tom2: [165, 112], floortom: [115, 72] };
      const [f0, f1] = fMap[instrument];
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f0, t);
      osc.frequency.exponentialRampToValueAtTime(f1, t + 0.12);
      const amp = ctx.createGain();
      amp.gain.setValueAtTime(vel * 0.85, t);
      amp.gain.exponentialRampToValueAtTime(0.0008, t + 0.34);
      osc.connect(amp);
      amp.connect(bus);
      osc.start(t);
      osc.stop(t + 0.36);
      return;
    }

    // Metallic cymbals & hi-hats
    const isOpen = instrument === 'hihat_open';
    const isCrash = instrument.startsWith('crash');
    const isRide = instrument.startsWith('ride');
    const decay = isCrash ? 1.4 : isRide ? 0.85 : isOpen ? 0.42 : 0.055;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, t);
    env.gain.linearRampToValueAtTime(vel * (isCrash ? 0.42 : 0.3), t + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0008, t + decay);
    env.connect(bus);

    if (isOpen) {
      const voice = { gain: env };
      this.openHatVoices.add(voice);
      window.setTimeout(() => this.openHatVoices.delete(voice), (decay + 0.2) * 1000);
    }

    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer!;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = isCrash ? 3400 : isRide ? 5200 : 7400;
    noise.connect(hp);
    hp.connect(env);
    noise.start(t, Math.random() * 0.5);
    noise.stop(t + decay + 0.03);
  }
}

export const drumSynth = new DrumSynthEngine();
