import * as THREE from 'three';
import { CanonicalDrumId, DrumHit } from '../types/paradiddle';

/** Visually proportioned 5A Hickory drumstick scaled to the 3D kit (pivoted at thumb/index fulcrum) */
export const STICK_TIP_LEN = 0.335; // fulcrum -> teardrop tip
export const STICK_BUTT_LEN = 0.138; // fulcrum -> butt end

export type HandSide = 'left' | 'right';
export type StrokeStyle = 'drum' | 'hihat' | 'crash' | 'ride';

export interface StrikeAnchor {
  /** Exact 3D world contact point on the drumhead or cymbal bow/edge */
  hitPos: [number, number, number];
  /** Slight lateral separation (+/- X) so alternating L/R hits don't stack identically */
  rollSpreadX: number;
  /** How naturally each hand can reach this piece (0 = preferred, higher = awkward) */
  leftCost: number;
  rightCost: number;
  /** Biomechanical stroke style */
  style: StrokeStyle;
  /** Natural drumhead rebound elasticity (0..1) */
  rebound: number;
  /** Base clearance above drum surface when traveling horizontally */
  clearanceY: number;
  /** Typical stick approach angle at impact (radians; negative tilts butt slightly higher) */
  impactTiltOffset: number;
}

/**
 * Exact surface contact coordinates matching the 3D kit geometry in DrumStage3D.tsx.
 * Coordinate system: drummer seated at ~[0, 0.86, +0.44] facing -Z, left = -X, right = +X.
 */
export const DRUM_STRIKE_ANCHORS: Record<Exclude<CanonicalDrumId, 'kick'>, StrikeAnchor> = {
  snare: {
    hitPos: [-0.34, 0.822, -0.14],
    rollSpreadX: 0.026,
    leftCost: 0.0,
    rightCost: 0.25,
    style: 'drum',
    rebound: 0.92,
    clearanceY: 0.14,
    impactTiltOffset: -0.06,
  },
  hihat: {
    hitPos: [-0.65, 0.988, -0.08],
    rollSpreadX: 0.018,
    leftCost: 0.55, // Right hand traditionally crosses over to play Hi-Hat
    rightCost: 0.0,
    style: 'hihat',
    rebound: 0.78,
    clearanceY: 0.11,
    impactTiltOffset: -0.04,
  },
  hihat_open: {
    hitPos: [-0.64, 1.04, -0.05],
    rollSpreadX: 0.018,
    leftCost: 0.55,
    rightCost: 0.0,
    style: 'hihat',
    rebound: 0.72,
    clearanceY: 0.12,
    impactTiltOffset: -0.09, // Slight shoulder/edge angle for sloshy open hats
  },
  tom1: {
    hitPos: [-0.24, 1.132, -0.532],
    rollSpreadX: 0.024,
    leftCost: 0.08,
    rightCost: 0.14,
    style: 'drum',
    rebound: 0.82,
    clearanceY: 0.16,
    impactTiltOffset: -0.14,
  },
  tom2: {
    hitPos: [0.24, 1.122, -0.512],
    rollSpreadX: 0.024,
    leftCost: 0.22,
    rightCost: 0.05,
    style: 'drum',
    rebound: 0.78,
    clearanceY: 0.16,
    impactTiltOffset: -0.14,
  },
  floortom: {
    hitPos: [0.64, 0.878, -0.12],
    rollSpreadX: 0.028,
    leftCost: 0.48,
    rightCost: 0.0,
    style: 'drum',
    rebound: 0.74,
    clearanceY: 0.15,
    impactTiltOffset: -0.05,
  },
  crash15: {
    hitPos: [-0.79, 1.288, -0.44],
    rollSpreadX: 0.02,
    leftCost: 0.05,
    rightCost: 0.35,
    style: 'crash',
    rebound: 0.65,
    clearanceY: 0.18,
    impactTiltOffset: -0.16,
  },
  crash17: {
    hitPos: [0.75, 1.305, -0.41],
    rollSpreadX: 0.02,
    leftCost: 0.65,
    rightCost: 0.02,
    style: 'crash',
    rebound: 0.65,
    clearanceY: 0.18,
    impactTiltOffset: -0.16,
  },
  ride17: {
    hitPos: [0.69, 1.072, -0.12],
    rollSpreadX: 0.018,
    leftCost: 0.72,
    rightCost: 0.0,
    style: 'ride',
    rebound: 0.86,
    clearanceY: 0.12,
    impactTiltOffset: -0.05,
  },
  ride20: {
    hitPos: [0.95, 1.24, -0.02],
    rollSpreadX: 0.018,
    leftCost: 0.95,
    rightCost: 0.0,
    style: 'ride',
    rebound: 0.82,
    clearanceY: 0.14,
    impactTiltOffset: -0.08,
  },
};

export interface ScheduledHandHit {
  time: number;
  instrument: Exclude<CanonicalDrumId, 'kick'>;
  velocity: number; // 1..127
  hand: HandSide;
  /** True when the opposite hand is hitting snare/left side simultaneously with right on hi-hat */
  isCrossed: boolean;
}

export interface DrummerSchedule {
  left: ScheduledHandHit[];
  right: ScheduledHandHit[];
  kickTimes: number[];
  kickVels: number[];
  /** Lookup map of assigned hand per event id so manual/visual sync stays consistent */
  handByEventId: Map<string, HandSide>;
}

/**
 * Natural drummer elbow/forearm anchor points (drummer seated at z = +0.44 facing -Z).
 * Wide elbow spacing creates the authentic drummer `/\` V-angle on snare/toms and
 * the unmistakable crossed-hand `X` posture when Right plays Hi-Hat over Left on Snare!
 */
const ELBOW_ANCHOR: Record<HandSide, THREE.Vector3> = {
  left: new THREE.Vector3(-0.56, 0.96, 0.34),
  right: new THREE.Vector3(0.54, 0.96, 0.34),
};

function isHiHat(id: CanonicalDrumId): boolean {
  return id === 'hihat' || id === 'hihat_open';
}

function isRide(id: CanonicalDrumId): boolean {
  return id === 'ride17' || id === 'ride20';
}

function dist3(a: [number, number, number], b: [number, number, number]): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.hypot(dx, dy, dz);
}

/**
 * Real-drummer sticking solver:
 * - Right-hand crossed groove on Hi-Hat while Left plays Snare backbeats
 * - Natural R-L-R-L hand alternation on fast snare rolls, tom fills, and 16th hi-hats
 * - Ergonomic chord resolution when 2+ instruments strike simultaneously
 */
export function buildDrummerSchedule(
  events: DrumHit[],
  mutedLanes: Set<CanonicalDrumId>,
): DrummerSchedule {
  const left: ScheduledHandHit[] = [];
  const right: ScheduledHandHit[] = [];
  const kickTimes: number[] = [];
  const kickVels: number[] = [];
  const handByEventId = new Map<string, HandSide>();

  // Filter active hand events (kick handled separately by bass drum pedal)
  const handNotes: Array<{ ev: DrumHit; inst: Exclude<CanonicalDrumId, 'kick'> }> = [];
  for (const ev of events) {
    if (mutedLanes.has(ev.instrument)) continue;
    if (ev.instrument === 'kick') {
      kickTimes.push(ev.time);
      kickVels.push(ev.velocity);
    } else {
      handNotes.push({ ev, inst: ev.instrument });
    }
  }

  let lastLeftTime = -10;
  let lastRightTime = -10;
  let lastLeftInst: Exclude<CanonicalDrumId, 'kick'> = 'snare';
  let lastRightInst: Exclude<CanonicalDrumId, 'kick'> = 'hihat';
  let lastHandUsed: HandSide = 'left';

  // Helper: look ahead briefly to see if a steady hi-hat/ride groove is happening right around t
  const hasNearbyGrooveCymbal = (startIdx: number, t: number): boolean => {
    for (let j = Math.max(0, startIdx - 3); j < Math.min(handNotes.length, startIdx + 4); j++) {
      const other = handNotes[j];
      if (Math.abs(other.ev.time - t) <= 0.22 && (isHiHat(other.inst) || isRide(other.inst))) {
        return true;
      }
    }
    return false;
  };

  let idx = 0;
  while (idx < handNotes.length) {
    // Group simultaneous notes within 26ms (flams/chords)
    const chordStart = handNotes[idx].ev.time;
    const chord: Array<{ ev: DrumHit; inst: Exclude<CanonicalDrumId, 'kick'> }> = [handNotes[idx]];
    let nextIdx = idx + 1;
    while (nextIdx < handNotes.length && handNotes[nextIdx].ev.time - chordStart <= 0.026) {
      chord.push(handNotes[nextIdx]);
      nextIdx++;
    }

    if (chord.length === 1) {
      const item = chord[0];
      const t = item.ev.time;
      const inst = item.inst;
      const anchor = DRUM_STRIKE_ANCHORS[inst];
      const dtLeft = t - lastLeftTime;
      const dtRight = t - lastRightTime;

      let chosen: HandSide;

      if (isHiHat(inst)) {
        // Standard groove = Right hand crossed over; fast 16th-note disco/funk hats (<118ms) alternate R-L-R-L!
        if (lastRightInst && isHiHat(lastRightInst) && dtRight < 0.118 && dtLeft > 0.055) {
          chosen = 'left';
        } else if (dtRight < 0.075 && dtLeft > 0.065) {
          chosen = 'left';
        } else {
          chosen = 'right';
        }
      } else if (isRide(inst)) {
        chosen = dtRight < 0.08 && dtLeft > 0.08 ? 'left' : 'right';
      } else if (inst === 'snare') {
        const grooveActive = hasNearbyGrooveCymbal(idx, t);
        if (grooveActive) {
          // Classic rock/pop groove: Left hand handles Snare while Right rides Hi-Hat/Ride
          chosen = dtLeft < 0.075 && dtRight > 0.13 ? 'right' : 'left';
        } else if (dtLeft < 0.26 || dtRight < 0.26) {
          // Snare roll or fill: alternate hands naturally (R-L-R-L)!
          chosen = lastHandUsed === 'right' ? 'left' : 'right';
        } else {
          chosen = 'left';
        }
      } else if (inst === 'tom1' || inst === 'tom2' || inst === 'floortom') {
        // Tom fills: alternate hands cleanly on rapid runs (< 290ms)!
        const lastTomDelta = Math.min(dtLeft, dtRight);
        if (lastTomDelta < 0.29) {
          chosen = lastHandUsed === 'right' ? 'left' : 'right';
          // Avoid extreme awkward cross on floor tom if right is plenty free
          if (inst === 'floortom' && chosen === 'left' && dtRight > 0.16 && lastRightInst === 'floortom') {
            chosen = 'right';
          }
        } else {
          chosen = anchor.rightCost <= anchor.leftCost ? 'right' : 'left';
        }
      } else if (inst === 'crash15') {
        // Left crash: left hand if free, or right hand if left just hit snare
        chosen = dtLeft < 0.09 && dtRight > 0.1 ? 'right' : 'left';
      } else {
        // crash17 (right crash)
        chosen = dtRight < 0.09 && dtLeft > 0.1 ? 'left' : 'right';
      }

      const crossed = chosen === 'right' && isHiHat(inst);
      const entry: ScheduledHandHit = {
        time: t,
        instrument: inst,
        velocity: item.ev.velocity,
        hand: chosen,
        isCrossed: crossed,
      };
      handByEventId.set(item.ev.id, chosen);
      if (chosen === 'left') {
        left.push(entry);
        lastLeftTime = t;
        lastLeftInst = inst;
      } else {
        right.push(entry);
        lastRightTime = t;
        lastRightInst = inst;
      }
      lastHandUsed = chosen;
    } else {
      // 2+ simultaneous notes: pick optimal pairing for left & right hand
      // Sort descending by velocity if >2 notes so primary two get clean hands
      const sorted = [...chord].sort((a, b) => b.ev.velocity - a.ev.velocity);
      const a = sorted[0];
      const b = sorted[1];

      // Iconic crossed-hand Hi-Hat + Snare pairing
      let leftItem: typeof a;
      let rightItem: typeof a;
      if (isHiHat(a.inst) && b.inst === 'snare') {
        rightItem = a;
        leftItem = b;
      } else if (isHiHat(b.inst) && a.inst === 'snare') {
        rightItem = b;
        leftItem = a;
      } else {
        const aAnc = DRUM_STRIKE_ANCHORS[a.inst];
        const bAnc = DRUM_STRIKE_ANCHORS[b.inst];
        const prevL = DRUM_STRIKE_ANCHORS[lastLeftInst].hitPos;
        const prevR = DRUM_STRIKE_ANCHORS[lastRightInst].hitPos;

        // Cost Option 1: left=a, right=b
        const costAB =
          aAnc.leftCost +
          bAnc.rightCost +
          0.35 * dist3(prevL, aAnc.hitPos) +
          0.35 * dist3(prevR, bAnc.hitPos);
        // Cost Option 2: left=b, right=a
        const costBA =
          bAnc.leftCost +
          aAnc.rightCost +
          0.35 * dist3(prevL, bAnc.hitPos) +
          0.35 * dist3(prevR, aAnc.hitPos);

        if (costAB <= costBA) {
          leftItem = a;
          rightItem = b;
        } else {
          leftItem = b;
          rightItem = a;
        }
      }

      const crossedRight = isHiHat(rightItem.inst);
      const lEntry: ScheduledHandHit = {
        time: leftItem.ev.time,
        instrument: leftItem.inst,
        velocity: leftItem.ev.velocity,
        hand: 'left',
        isCrossed: false,
      };
      const rEntry: ScheduledHandHit = {
        time: rightItem.ev.time,
        instrument: rightItem.inst,
        velocity: rightItem.ev.velocity,
        hand: 'right',
        isCrossed: crossedRight,
      };

      left.push(lEntry);
      right.push(rEntry);
      handByEventId.set(leftItem.ev.id, 'left');
      handByEventId.set(rightItem.ev.id, 'right');

      // Assign any rare 3rd simultaneous note to whichever hand matches best
      for (let k = 2; k < sorted.length; k++) {
        const extra = sorted[k];
        const anc = DRUM_STRIKE_ANCHORS[extra.inst];
        handByEventId.set(extra.ev.id, anc.leftCost <= anc.rightCost ? 'left' : 'right');
      }

      lastLeftTime = leftItem.ev.time;
      lastLeftInst = leftItem.inst;
      lastRightTime = rightItem.ev.time;
      lastRightInst = rightItem.inst;
      lastHandUsed = 'right';
    }

    idx = nextIdx;
  }

  return { left, right, kickTimes, kickVels, handByEventId };
}

/**
 * Computes exact target tip position and realistic wrist/fulcrum position for a hand hitting an instrument.
 * Guarantees distance(wrist, tip) == STICK_TIP_LEN and natural forearm posture (including crossed-hand hi-hat).
 */
export function computeHandHitGeometry(
  hand: HandSide,
  inst: Exclude<CanonicalDrumId, 'kick'>,
  outTip: THREE.Vector3,
  outWrist: THREE.Vector3,
): void {
  const anchor = DRUM_STRIKE_ANCHORS[inst];
  const spreadSign = hand === 'left' ? -1 : 1;
  outTip.set(
    anchor.hitPos[0] + spreadSign * anchor.rollSpreadX,
    anchor.hitPos[1],
    anchor.hitPos[2],
  );

  // Direction from hit target back toward drummer's left/right elbow-forearm line
  const elbow = ELBOW_ANCHOR[hand];
  const dirBack = _tmpVecA.copy(elbow).sub(outTip);

  // Keep wrist at an authentic playing height above the drumhead (elevated cleanly when crossed over)
  const isCrossedHiHat = hand === 'right' && isHiHat(inst);
  const desiredWristY = isCrossedHiHat
    ? outTip.y + 0.105 // Right wrist comfortably clears Left forearm/stick over snare
    : anchor.style === 'crash'
      ? outTip.y - 0.055
      : anchor.style === 'ride'
        ? outTip.y + 0.032
        : outTip.y + 0.068;

  // Preserve natural horizontal V-angle toward drummer's elbow while dialing exact wrist elevation
  dirBack.y = (desiredWristY - outTip.y) * 1.18;

  // Slightly pull crossed-hand right elbow inward toward torso (just like a real drummer reaching across!)
  if (isCrossedHiHat) {
    dirBack.x *= 0.82;
    dirBack.z += 0.16;
  }

  if (dirBack.lengthSq() < 1e-6) {
    dirBack.set(hand === 'left' ? -0.14 : 0.14, 0.08, 0.32);
  }
  dirBack.normalize();

  outWrist.copy(outTip).addScaledVector(dirBack, STICK_TIP_LEN);
}

export interface ManualStrikeState {
  instrument: Exclude<CanonicalDrumId, 'kick'>;
  velocity: number;
  triggeredAt: number; // performance.now() in seconds
}

export interface EvaluatedStickPose {
  wristPos: THREE.Vector3;
  aimPos: THREE.Vector3;
  /** Upward wrist pitch above impact plane (radians, >= 0) */
  pitchUpRad: number;
  /** Wrist pronation/glancing roll (radians) */
  rollRad: number;
  /** Lateral crash glancing sweep (radians) */
  yawSweepRad: number;
  /** 0..1 intensity of fast downstroke (drives subtle tip blur streak) */
  whipIntensity: number;
}

// Reusable scratch vectors to ensure ZERO per-frame GC allocations at 120fps
const _tmpVecA = new THREE.Vector3();
const _prevTip = new THREE.Vector3();
const _prevWrist = new THREE.Vector3();
const _nextTip = new THREE.Vector3();
const _nextWrist = new THREE.Vector3();
const _restTip = new THREE.Vector3();
const _restWrist = new THREE.Vector3();

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** Binary search: returns index of first element with time > curTime */
function upperBoundHits(list: ScheduledHandHit[], curTime: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].time <= curTime) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Evaluates realistic drummer wrist + stick trajectory for one hand at playback time `curTime`.
 * Combines:
 * 1) Elastic post-hit head rebound (immediately after impact)
 * 2) Curved 3D clearance arc when traveling between drums
 * 3) Velocity-scaled Moeller upstroke prep + snappy whip downstroke hitting EXACTLY at delta == 0
 * 4) Glancing side-arc sweep on Crash cymbals
 * 5) Relaxed breathing ready posture + subtle BPM groove pulse when resting
 */
export function evaluateHandPose(
  hand: HandSide,
  schedule: ScheduledHandHit[],
  curTime: number,
  wallSec: number,
  bpm: number,
  isPlaying: boolean,
  playMode: boolean,
  manualStrike: ManualStrikeState | null,
  outPose: EvaluatedStickPose,
): void {
  // Default natural ready posture (Left hovering over Snare, Right hovering over Hi-Hat)
  const restInst: Exclude<CanonicalDrumId, 'kick'> = hand === 'left' ? 'snare' : 'hihat';
  computeHandHitGeometry(hand, restInst, _restTip, _restWrist);
  const breathe = Math.sin(wallSec * 2.1 + (hand === 'left' ? 0 : 0.8)) * 0.008;
  const groovePulse =
    isPlaying && bpm > 40
      ? Math.sin(curTime * (bpm / 60) * Math.PI * 2) * 0.009
      : 0;

  // --- MODE A: Manual / Play-Mode / Stopped click hit ---
  if (!isPlaying || playMode) {
    const age = manualStrike ? wallSec - manualStrike.triggeredAt : 99;
    if (manualStrike && age >= 0 && age < 0.42) {
      const normVel = Math.max(0.3, Math.min(1.0, manualStrike.velocity / 127));
      const anc = DRUM_STRIKE_ANCHORS[manualStrike.instrument];
      computeHandHitGeometry(hand, manualStrike.instrument, _nextTip, _nextWrist);

      // Instant strike snap (0..22ms) -> elastic drumhead rebound (22..180ms) -> smooth settle
      let pitchUp = 0;
      let wristLift = 0;
      let yawSweep = 0;
      let whip = 0;

      if (age < 0.022) {
        const u = age / 0.022;
        pitchUp = (1 - u * u) * (0.22 + normVel * 0.35);
        whip = (1 - u) * normVel;
      } else {
        const rebT = (age - 0.022) / 0.16;
        const reboundCurve = Math.sin(Math.min(1, rebT) * Math.PI) * Math.exp(-rebT * 1.4);
        const restPitch = 0.2;
        pitchUp = restPitch * smoothstep((age - 0.022) / 0.25) + reboundCurve * (0.34 + normVel * 0.42) * anc.rebound;
        wristLift = reboundCurve * (0.02 + normVel * 0.032);
        if (anc.style === 'crash') {
          yawSweep = (hand === 'left' ? -1 : 1) * reboundCurve * (0.14 + normVel * 0.16);
        }
      }

      const blendToRest = smoothstep((age - 0.22) / 0.2);
      outPose.wristPos.copy(_nextWrist).lerp(_restWrist, blendToRest * 0.45);
      outPose.wristPos.y += wristLift + breathe;
      outPose.aimPos.copy(_nextTip).lerp(_restTip, blendToRest * 0.45);
      outPose.pitchUpRad = pitchUp;
      outPose.rollRad = (hand === 'left' ? 0.14 : -0.14) + yawSweep * 0.4;
      outPose.yawSweepRad = yawSweep;
      outPose.whipIntensity = whip;
      return;
    }

    // Idle relaxed drummer stance
    outPose.wristPos.copy(_restWrist);
    outPose.wristPos.y += 0.022 + breathe + groovePulse;
    outPose.aimPos.copy(_restTip);
    outPose.pitchUpRad = 0.22 + breathe * 1.8;
    outPose.rollRad = hand === 'left' ? 0.12 : -0.12;
    outPose.yawSweepRad = 0;
    outPose.whipIntensity = 0;
    return;
  }

  // --- MODE B: Full Predictive Biomechanical Playback Kinematics ---
  const nextIdx = upperBoundHits(schedule, curTime);
  const prevEv = nextIdx > 0 ? schedule[nextIdx - 1] : null;
  const nextEv = nextIdx < schedule.length ? schedule[nextIdx] : null;

  const dtSincePrev = prevEv ? curTime - prevEv.time : 99;
  const dtToNext = nextEv ? nextEv.time - curTime : 99;

  // Case 1: Long rest before first note or long pause after last note
  if (!prevEv && (!nextEv || dtToNext > 0.65)) {
    outPose.wristPos.copy(_restWrist);
    outPose.wristPos.y += 0.024 + breathe + groovePulse;
    outPose.aimPos.copy(_restTip);
    outPose.pitchUpRad = 0.24 + groovePulse * 2.2;
    outPose.rollRad = hand === 'left' ? 0.12 : -0.12;
    outPose.yawSweepRad = 0;
    outPose.whipIntensity = 0;
    return;
  }

  // Compute start (prev or rest) and destination (next or rest) 3D anchors
  const hasActivePrev = prevEv !== null && dtSincePrev < 0.72;
  const hasActiveNext = nextEv !== null && dtToNext < 0.72;

  const prevAnc = prevEv ? DRUM_STRIKE_ANCHORS[prevEv.instrument] : DRUM_STRIKE_ANCHORS[restInst];
  const nextAnc = nextEv ? DRUM_STRIKE_ANCHORS[nextEv.instrument] : DRUM_STRIKE_ANCHORS[restInst];

  if (prevEv) {
    computeHandHitGeometry(hand, prevEv.instrument, _prevTip, _prevWrist);
  } else {
    _prevTip.copy(_restTip);
    _prevWrist.copy(_restWrist);
  }

  if (nextEv) {
    computeHandHitGeometry(hand, nextEv.instrument, _nextTip, _nextWrist);
  } else {
    _nextTip.copy(_restTip);
    _nextWrist.copy(_restWrist);
  }

  // Determine travel interpolation factor `travelU` (0 = at prev drum, 1 = at next drum)
  let travelU = 1;
  let arcLift = 0;
  if (hasActivePrev && hasActiveNext && prevEv && nextEv) {
    const gap = Math.max(0.035, nextEv.time - prevEv.time);
    // Stay briefly on previous drum during initial 18% rebound, then glide smoothly so stick arrives BEFORE downstroke
    const rawU = (dtSincePrev - Math.min(0.03, gap * 0.14)) / Math.max(0.02, gap * 0.68);
    travelU = smoothstep(rawU);

    // Clearance arc when switching to a different drum (prevents clipping through hoops/shells!)
    if (prevEv.instrument !== nextEv.instrument) {
      const dist = _prevTip.distanceTo(_nextTip);
      arcLift = Math.sin(travelU * Math.PI) * Math.min(0.14, dist * 0.14);
    }
  } else if (hasActivePrev && !hasActiveNext) {
    // Relax smoothly toward rest posture after last hit
    travelU = smoothstep((dtSincePrev - 0.22) / 0.45);
  } else if (!hasActivePrev && hasActiveNext) {
    // Approach first upcoming drum smoothly
    travelU = smoothstep(1 - dtToNext / 0.45);
    const dist = _prevTip.distanceTo(_nextTip);
    arcLift = Math.sin(travelU * Math.PI) * Math.min(0.1, dist * 0.12);
  }

  outPose.wristPos.copy(_prevWrist).lerp(_nextWrist, travelU);
  outPose.aimPos.copy(_prevTip).lerp(_nextTip, travelU);

  // --- Compute Pitch (Rebound from prevEv + Moeller Prep/Whip into nextEv) ---
  let reboundPitch = 0;
  let reboundWristLift = 0;
  let crashSweep = 0;

  if (prevEv && dtSincePrev >= 0 && dtSincePrev < 0.28) {
    const velPrev = Math.max(0.28, Math.min(1.0, prevEv.velocity / 127));
    const maxReboundTime = Math.min(0.19, dtToNext > 0.04 ? dtToNext * 0.65 : 0.19);
    const rFrac = dtSincePrev / Math.max(0.04, maxReboundTime);
    if (rFrac <= 1.4) {
      // Crisp elastic head bounce: rises rapidly right after contact (0..35%), settles naturally
      const bounce = Math.sin(Math.min(1, rFrac) * Math.PI) * Math.exp(-rFrac * 0.85);
      reboundPitch = bounce * (0.28 + velPrev * 0.44) * prevAnc.rebound;
      reboundWristLift = bounce * (0.015 + velPrev * 0.028);

      // Glancing side-arc follow-through on Crash cymbals
      if (prevAnc.style === 'crash') {
        const sweepDir = prevEv.instrument === 'crash15' ? -1 : 1;
        crashSweep = sweepDir * bounce * (0.16 + velPrev * 0.18);
      }
    }
  }

  let prepPitch = 0;
  let prepWristWave = 0;
  let whipIntensity = 0;

  if (nextEv && dtToNext >= 0) {
    const velNext = Math.max(0.25, Math.min(1.0, nextEv.velocity / 127));
    // Available time window for this stroke's Moeller preparation & downstroke
    const gap = prevEv ? Math.max(0.04, nextEv.time - prevEv.time) : 0.4;
    const strokeWindow = Math.min(0.25, Math.max(0.055, gap * 0.82));

    if (dtToNext <= strokeWindow) {
      // u goes 0.0 (start of prep) -> 1.0 (EXACT MOMENT OF IMPACT!)
      const u = 1 - dtToNext / strokeWindow;

      // Velocity-controlled stroke height (ghost note = low ~18°, heavy accent/crash = expressive ~72°!)
      const speedScale = Math.min(1.0, Math.max(0.48, gap / 0.15)); // Tighter wrist strokes on blazing 16ths
      const peakAngle =
        (nextAnc.style === 'crash' ? 0.56 : 0.3) +
        velNext * (nextAnc.style === 'crash' ? 0.78 : 0.82) * speedScale;

      // Peak of upstroke happens around u = 0.55; final 45% is explosive Moeller downstroke whip!
      const apexU = 0.55;
      if (u < apexU) {
        const rise = smoothstep(u / apexU);
        prepPitch = rise * peakAngle;
        // Forearm/wrist rises slightly ahead of tip (Moeller pump!)
        prepWristWave = Math.sin(rise * Math.PI * 0.85) * (0.026 + velNext * 0.056) * speedScale;
      } else {
        const downU = (u - apexU) / (1 - apexU); // 0 -> 1
        // Cubic acceleration into the drumhead so tip whips fast and lands at 0 rad precisely at u=1
        const easedDrop = 1 - Math.pow(downU, 2.85);
        prepPitch = easedDrop * peakAngle;
        // Wrist drops slightly BEFORE the tip snaps down (authentic Moeller whip lag!)
        prepWristWave = Math.max(0, 1 - Math.pow(downU, 1.4)) * (0.022 + velNext * 0.05) * speedScale;
        whipIntensity = Math.pow(downU, 1.65) * velNext * (peakAngle > 0.48 ? 1.0 : 0.62);
      }
    } else if (dtToNext < 0.6) {
      // Waiting calmly above target before next prep starts
      prepPitch = 0.2 + groovePulse * 2.0;
    }
  } else if (dtSincePrev >= 0.28) {
    prepPitch = 0.22 + breathe * 1.5;
  }

  // Blend rebound & next prep smoothly (take max so rapid strokes flow continuously without dipping to zero mid-air!)
  let finalPitch = Math.max(reboundPitch, prepPitch);

  // Brief realistic head contact compression right at impact (±10ms), keeping tip flush on the drumhead surface
  const isImpactMoment = (prevEv && dtSincePrev < 0.014) || (nextEv && dtToNext < 0.01);
  if (isImpactMoment) {
    finalPitch = 0;
  }

  // Apply wrist vertical wave + clearance arc + subtle breathing when resting
  const restWeight = !hasActivePrev && !hasActiveNext ? 1 : 0;
  outPose.wristPos.y +=
    Math.max(reboundWristLift, prepWristWave) +
    arcLift +
    restWeight * (0.02 + breathe + groovePulse);

  // At impact (finalPitch == 0) the teardrop tip touches aimPos with millimeter accuracy
  outPose.pitchUpRad = Math.max(0, finalPitch);

  // Natural wrist pronation/supination roll (thumbs slightly inward on snare/toms, slightly angled on cymbals)
  const baseRoll = hand === 'left' ? 0.14 : -0.14;
  outPose.rollRad = baseRoll + crashSweep * 0.45 + (finalPitch - 0.2) * (hand === 'left' ? -0.08 : 0.08);
  outPose.yawSweepRad = crashSweep;
  outPose.whipIntensity = whipIntensity;
}

/**
 * Evaluates realistic bass drum kick beater pull-back anticipation & slam angle.
 * Rest angle = 0.36 rad (pulled back); Impact angle = -0.06 rad (pressed flush into bass batter head).
 */
export function evaluateKickBeaterAngle(
  kickTimes: number[],
  kickVels: number[],
  curTime: number,
  isPlaying: boolean,
  playMode: boolean,
  fallbackHitEnergy: number,
): number {
  const REST_ANGLE = 0.36;
  const IMPACT_ANGLE = -0.04;

  if (!isPlaying || playMode || kickTimes.length === 0) {
    return REST_ANGLE - Math.min(0.42, fallbackHitEnergy * 0.52);
  }

  // Binary search next kick
  let lo = 0;
  let hi = kickTimes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (kickTimes[mid] <= curTime) lo = mid + 1;
    else hi = mid;
  }

  const prevTime = lo > 0 ? kickTimes[lo - 1] : -10;
  const nextTime = lo < kickTimes.length ? kickTimes[lo] : 99999;
  const nextVel = lo < kickVels.length ? kickVels[lo] / 127 : 0.85;
  const dtSincePrev = curTime - prevTime;
  const dtToNext = nextTime - curTime;

  // 1) Right after impact (0..110ms): rapid rebound off bass drum batter head
  if (dtSincePrev >= 0 && dtSincePrev < 0.11) {
    const reb = smoothstep(dtSincePrev / 0.11);
    return IMPACT_ANGLE + reb * (REST_ANGLE - IMPACT_ANGLE);
  }

  // 2) Pull-back anticipation + fast foot-press slam (115ms -> 0ms before impact)
  if (dtToNext >= 0 && dtToNext < 0.115) {
    const u = 1 - dtToNext / 0.115; // 0 -> 1
    if (u < 0.48) {
      // Foot lifts/cocks beater further back proportional to kick velocity
      const cock = smoothstep(u / 0.48);
      return REST_ANGLE + cock * (0.14 + nextVel * 0.18);
    }
    // Explosive forward slam into batter head!
    const slam = Math.pow((u - 0.48) / 0.52, 2.4);
    const cocked = REST_ANGLE + (0.14 + nextVel * 0.18);
    return cocked + slam * (IMPACT_ANGLE - cocked);
  }

  return REST_ANGLE;
}
