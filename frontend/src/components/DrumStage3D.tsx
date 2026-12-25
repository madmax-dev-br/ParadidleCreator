import React, { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import * as THREE from 'three';
import {
  Camera,
  Eye,
  Gamepad2,
  Gauge,
  Keyboard,
  Pause,
  Play,
  RotateCcw,
  Square,
  Wand2,
} from 'lucide-react';
import {
  CameraPreset,
  CanonicalDrumId,
  DifficultyName,
  DrumHit,
  PlayScoreState,
} from '../types/paradiddle';
import { DRUM_PIECES, DRUM_PIECE_MAP } from '../utils/drumKitConfig';
import {
  buildDrummerSchedule,
  DRUM_STRIKE_ANCHORS,
  DrummerSchedule,
  evaluateHandPose,
  evaluateKickBeaterAngle,
  EvaluatedStickPose,
  HandSide,
  ManualStrikeState,
  STICK_BUTT_LEN,
  STICK_TIP_LEN,
} from '../utils/drummerKinematics';

export interface DrumStage3DHandle {
  triggerHitVisual: (instrument: CanonicalDrumId, velocity: number, isUser?: boolean) => void;
}

interface DrumStage3DProps {
  events: DrumHit[];
  bpm: number;
  visualTimeRef: React.MutableRefObject<number>;
  hitNoteIdsRef: React.MutableRefObject<Set<string>>;
  isPlaying: boolean;
  displayTime: number;
  duration: number;
  stemsLoading: boolean;
  playbackRate: number;
  difficulty: DifficultyName;
  availableDifficulties?: DifficultyName[];
  onSeekStart: () => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onChangePlaybackRate: (rate: number) => void;
  onChangeDifficulty: (diff: DifficultyName) => void;
  playMode: boolean;
  onTogglePlayMode: () => void;
  onPadHit: (instrument: CanonicalDrumId, velocity: number) => void;
  playScore: PlayScoreState;
  mutedLanes: Set<CanonicalDrumId>;
  softPreview?: boolean;
  hideTransportDock?: boolean;
}

function formatStageTime(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

interface DrumRigNode {
  id: CanonicalDrumId;
  group: THREE.Group;
  glowMaterial: THREE.MeshStandardMaterial;
  ringMesh: THREE.Mesh;
  baseY: number;
  baseRotX: number;
  baseRotZ: number;
  hitEnergy: number;
  wobbleX: number;
  wobbleZ: number;
  wobbleVelX: number;
  wobbleVelZ: number;
  topPlate?: THREE.Object3D;
  beaterPivot?: THREE.Object3D;
  openTarget?: number;
  openCurrent?: number;
}

interface ReceptorRig {
  group: THREE.Group;
  outerMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
  flameGroup: THREE.Group;
  flameOuterMat: THREE.MeshBasicMaterial;
  flameCoreMat: THREE.MeshBasicMaterial;
  baseY: number;
  flash: number;
}

interface StickRig {
  wristGroup: THREE.Group;
  pivotGroup: THREE.Group;
  blurMesh: THREE.Mesh;
  blurMat: THREE.MeshBasicMaterial;
  pose: EvaluatedStickPose;
  smoothWrist: THREE.Vector3;
  smoothAim: THREE.Vector3;
  smoothPitch: number;
  smoothYaw: number;
  smoothRoll: number;
  initialized: boolean;
}

interface PulseRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  maxScale: number;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

const CAMERA_PRESETS: Record<
  CameraPreset,
  { theta: number; phi: number; radius: number; target: [number, number, number] }
> = {
  pov: { theta: 0, phi: 0.41, radius: 2.58, target: [0.04, 1.08, -0.58] },
  overhead: { theta: 0, phi: 1.18, radius: 2.85, target: [0.04, 0.72, -0.35] },
  front: { theta: Math.PI, phi: 0.36, radius: 3.05, target: [0.0, 0.88, -0.38] },
  orbit: { theta: 0.56, phi: 0.44, radius: 2.8, target: [0.04, 0.9, -0.42] },
};

const HW_Z_NEAR = -0.82;
const HW_Z_FAR = -7.2;
const HW_Y_NEAR = 1.48;
const HW_Y_FAR = 2.38;
const HW_WIDTH = 2.32;
const HW_LEN = Math.abs(HW_Z_FAR - HW_Z_NEAR);
const SLOPE_ANGLE = Math.atan2(HW_Y_FAR - HW_Y_NEAR, HW_LEN);

export const DrumStage3D = forwardRef<DrumStage3DHandle, DrumStage3DProps>(
  (
    {
      events,
      bpm,
      visualTimeRef,
      hitNoteIdsRef,
      isPlaying,
      displayTime,
      duration,
      stemsLoading,
      playbackRate,
      difficulty,
      availableDifficulties = ['Easy', 'Medium', 'Hard', 'Expert'],
      onSeekStart,
      onTogglePlay,
      onStop,
      onChangePlaybackRate,
      onChangeDifficulty,
      playMode,
      onTogglePlayMode,
      onPadHit,
      playScore,
      mutedLanes,
      softPreview = false,
      hideTransportDock = false,
    },
    ref,
  ) => {
    const mountRef = useRef<HTMLDivElement | null>(null);
    const [cameraPreset, setCameraPreset] = useState<CameraPreset>('pov');
    const [showHighway, setShowHighway] = useState(true);
    const [showSticks, setShowSticks] = useState(true);
    const [showPads, setShowPads] = useState(false);
    const [highwaySpeed, setHighwaySpeed] = useState(1.7);
    const [hoveredPiece, setHoveredPiece] = useState<CanonicalDrumId | null>(null);

    const eventsRef = useRef(events);
    eventsRef.current = events;
    const bpmRef = useRef(bpm);
    bpmRef.current = bpm;
    const isPlayingRef = useRef(isPlaying);
    isPlayingRef.current = isPlaying;
    const playModeRef = useRef(playMode);
    playModeRef.current = playMode;
    const showHighwayRef = useRef(showHighway);
    showHighwayRef.current = showHighway;
    const showSticksRef = useRef(showSticks);
    showSticksRef.current = showSticks;
    const highwaySpeedRef = useRef(highwaySpeed);
    highwaySpeedRef.current = highwaySpeed;
    const mutedLanesRef = useRef(mutedLanes);
    mutedLanesRef.current = mutedLanes;
    const onPadHitRef = useRef(onPadHit);
    onPadHitRef.current = onPadHit;

    // Three.js scene entity refs
    const rigMapRef = useRef<Map<CanonicalDrumId, DrumRigNode>>(new Map());
    const receptorMapRef = useRef<Map<CanonicalDrumId, ReceptorRig>>(new Map());
    const strikeBarFlashRef = useRef(0);
    const strikeBarMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
    const sticksRef = useRef<{ left: StickRig; right: StickRig } | null>(null);
    const drummerScheduleRef = useRef<DrummerSchedule>({
      left: [],
      right: [],
      kickTimes: [],
      kickVels: [],
      handByEventId: new Map(),
    });
    const manualStrikesRef = useRef<{
      left: ManualStrikeState | null;
      right: ManualStrikeState | null;
      lastHand: HandSide;
      lastTime: number;
    }>({
      left: null,
      right: null,
      lastHand: 'left',
      lastTime: -10,
    });
    const pulsesRef = useRef<PulseRing[]>([]);
    const sparksRef = useRef<SparkParticle[]>([]);
    const sparkGeoRef = useRef<THREE.SphereGeometry | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const kickLightRef = useRef<THREE.PointLight | null>(null);

    const camOrbitRef = useRef({
      theta: CAMERA_PRESETS.pov.theta,
      phi: CAMERA_PRESETS.pov.phi,
      radius: CAMERA_PRESETS.pov.radius,
      targetTheta: CAMERA_PRESETS.pov.theta,
      targetPhi: CAMERA_PRESETS.pov.phi,
      targetRadius: CAMERA_PRESETS.pov.radius,
      lookAt: new THREE.Vector3(...CAMERA_PRESETS.pov.target),
      targetLookAt: new THREE.Vector3(...CAMERA_PRESETS.pov.target),
    });

    const spawnPulse = (pos: THREE.Vector3, colorHex: string, scale = 1.0, tiltX = -Math.PI / 2) => {
      const scene = sceneRef.current;
      if (!scene) return;
      const geo = new THREE.RingGeometry(0.065, 0.115, 32);
      const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(pos);
      mesh.position.y += 0.02;
      mesh.rotation.x = tiltX;
      scene.add(mesh);
      pulsesRef.current.push({ mesh, mat, age: 0, maxAge: 0.34, maxScale: 2.7 * scale });
    };

    const spawnGuitarHeroSparks = (origin: THREE.Vector3, colorHex: string, count = 12, spread = 1.0) => {
      const scene = sceneRef.current;
      const geo = sparkGeoRef.current;
      if (!scene || !geo) return;
      for (let i = 0; i < count; i++) {
        const isWhiteCore = i % 3 === 0;
        const mat = new THREE.MeshBasicMaterial({
          color: isWhiteCore ? '#ffffff' : colorHex,
          transparent: true,
          opacity: 1.0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.copy(origin);
        mesh.position.x += (Math.random() - 0.5) * 0.06 * spread;
        const angle = Math.random() * Math.PI * 2;
        const speed = (0.7 + Math.random() * 1.55) * spread;
        const vel = new THREE.Vector3(
          Math.cos(angle) * speed * 0.65,
          1.25 + Math.random() * 1.9,
          Math.sin(angle) * speed * 0.45 + 0.35,
        );
        const s = 0.65 + Math.random() * 0.9;
        mesh.scale.set(s, s, s);
        scene.add(mesh);
        sparksRef.current.push({
          mesh,
          mat,
          vel,
          age: 0,
          maxAge: 0.28 + Math.random() * 0.22,
        });
      }
    };

    const triggerHitVisual = (instrument: CanonicalDrumId, velocity: number, _isUser = false) => {
      const normVel = Math.max(0.32, Math.min(1.0, velocity / 127));
      const rigId: CanonicalDrumId = instrument === 'hihat_open' ? 'hihat' : instrument;
      const rig = rigMapRef.current.get(rigId);
      const spec = DRUM_PIECE_MAP[instrument];

      // 1) 3D Drumkit physical impact + shockwave ring
      if (rig) {
        rig.hitEnergy = Math.min(1.5, rig.hitEnergy * 0.25 + normVel * 1.25);
        if (spec.kind === 'cymbal' || spec.kind === 'hihat') {
          rig.wobbleVelX += (Math.random() - 0.5) * 3.6 * normVel + 3.0 * normVel;
          rig.wobbleVelZ += (Math.random() - 0.5) * 4.4 * normVel;
        }
        if (rigId === 'hihat') {
          rig.openTarget = instrument === 'hihat_open' ? 0.056 : 0.0;
        }
        const pulsePos = new THREE.Vector3(...spec.pos3D);
        spawnPulse(
          pulsePos,
          spec.color,
          spec.kind === 'kick' ? 1.65 : spec.kind === 'cymbal' ? 1.35 : 1.0,
          spec.kind === 'kick' ? 0 : -Math.PI / 2,
        );
      }

      if (instrument === 'kick' && kickLightRef.current) {
        kickLightRef.current.intensity = 6.5 * normVel;
      }

      // 2) Guitar Hero Receptor Flame + Spark Explosion right on the Strike Bar!
      if (showHighwayRef.current) {
        if (instrument === 'kick') {
          strikeBarFlashRef.current = 1.0;
          // Twin fiery orange bursts along the strike bar
          spawnGuitarHeroSparks(new THREE.Vector3(-0.72, HW_Y_NEAR + 0.04, HW_Z_NEAR), spec.color, 9, 1.3);
          spawnGuitarHeroSparks(new THREE.Vector3(0.03, HW_Y_NEAR + 0.04, HW_Z_NEAR), '#ffffff', 10, 1.4);
          spawnGuitarHeroSparks(new THREE.Vector3(0.76, HW_Y_NEAR + 0.04, HW_Z_NEAR), spec.color, 9, 1.3);
        } else {
          const rec = receptorMapRef.current.get(instrument);
          if (rec) {
            rec.flash = Math.min(1.35, 0.95 + normVel * 0.4);
            const recPos = new THREE.Vector3(spec.highwayX, HW_Y_NEAR + 0.05, HW_Z_NEAR);
            spawnGuitarHeroSparks(recPos, spec.color, Math.round(10 + normVel * 6), 0.95);
            spawnPulse(recPos, spec.color, 0.85, -Math.PI / 2 + SLOPE_ANGLE);
          }
        }
      }

      // 3) Interactive / Play-Mode manual drumstick strike (auto-alternates hands on fast taps!)
      if (instrument !== 'kick') {
        const ms = manualStrikesRef.current;
        const nowSec = performance.now() / 1000;
        const anc = DRUM_STRIKE_ANCHORS[instrument];
        let hand: HandSide;
        if (instrument === 'hihat' || instrument === 'hihat_open') {
          hand = nowSec - ms.lastTime < 0.14 && ms.lastHand === 'right' ? 'left' : 'right';
        } else if (instrument === 'snare' || instrument === 'tom1' || instrument === 'tom2') {
          if (nowSec - ms.lastTime < 0.28) {
            hand = ms.lastHand === 'right' ? 'left' : 'right';
          } else {
            hand = anc.leftCost <= anc.rightCost ? 'left' : 'right';
          }
        } else {
          hand = anc.leftCost <= anc.rightCost ? 'left' : 'right';
        }
        ms[hand] = { instrument, velocity, triggeredAt: nowSec };
        ms.lastHand = hand;
        ms.lastTime = nowSec;
      }
    };

    useImperativeHandle(ref, () => ({ triggerHitVisual }));

    // Recompute biomechanical left/right sticking schedule whenever events or muted lanes change
    useEffect(() => {
      drummerScheduleRef.current = buildDrummerSchedule(events, mutedLanes);
    }, [events, mutedLanes]);

    useEffect(() => {
      const p = CAMERA_PRESETS[cameraPreset];
      camOrbitRef.current.targetTheta = p.theta;
      camOrbitRef.current.targetPhi = p.phi;
      camOrbitRef.current.targetRadius = p.radius;
      camOrbitRef.current.targetLookAt.set(...p.target);
    }, [cameraPreset]);

    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color('#070709');
      scene.fog = new THREE.FogExp2('#070709', 0.1);
      sceneRef.current = scene;

      const camera = new THREE.PerspectiveCamera(
        50,
        Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
        0.05,
        60,
      );

      const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(container.clientWidth, container.clientHeight);
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      container.innerHTML = '';
      container.appendChild(renderer.domElement);

      sparkGeoRef.current = new THREE.SphereGeometry(0.016, 6, 6);

      // --- CLEAN STUDIO LIGHTING (Neutral warm key + subtle cool architectural fill) ---
      const hemi = new THREE.HemisphereLight('#e4e8f0', '#0a0a0d', 0.85);
      scene.add(hemi);

      const keyLight = new THREE.SpotLight('#fff6ea', 24, 16, Math.PI / 3.1, 0.5, 1.2);
      keyLight.position.set(1.5, 4.5, 2.3);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.bias = -0.0005;
      scene.add(keyLight);

      const rimLeft = new THREE.PointLight('#a1b4d0', 5.5, 9);
      rimLeft.position.set(-2.5, 2.3, -1.9);
      scene.add(rimLeft);

      const rimRight = new THREE.PointLight('#d6b99c', 5.0, 9);
      rimRight.position.set(2.6, 2.2, -1.8);
      scene.add(rimRight);

      const kickLight = new THREE.PointLight('#f97316', 0.3, 4.5);
      kickLight.position.set(0, 0.42, -0.42);
      scene.add(kickLight);
      kickLightRef.current = kickLight;

      // --- MATTE STUDIO FLOOR & ACOUSTIC DRUM RUG ---
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(24, 24),
        new THREE.MeshStandardMaterial({ color: '#09090b', roughness: 0.78, metalness: 0.15 }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      scene.add(floor);

      const grid = new THREE.GridHelper(16, 32, '#1f1f24', '#141418');
      grid.position.y = 0.002;
      scene.add(grid);

      const rug = new THREE.Mesh(
        new THREE.CylinderGeometry(1.48, 1.5, 0.014, 48),
        new THREE.MeshStandardMaterial({ color: '#121216', roughness: 0.94, metalness: 0.02 }),
      );
      rug.position.set(0.05, 0.007, -0.32);
      rug.receiveShadow = true;
      scene.add(rug);

      const rugTrim = new THREE.Mesh(
        new THREE.RingGeometry(1.45, 1.48, 64),
        new THREE.MeshBasicMaterial({ color: '#3f3f46', transparent: true, opacity: 0.5, side: THREE.DoubleSide }),
      );
      rugTrim.rotation.x = -Math.PI / 2;
      rugTrim.position.set(0.05, 0.016, -0.32);
      scene.add(rugTrim);

      // Shared physical drum materials
      const chromeMat = new THREE.MeshStandardMaterial({ color: '#e4e4e7', metalness: 0.92, roughness: 0.15 });
      const darkHardwareMat = new THREE.MeshStandardMaterial({ color: '#1c1c21', metalness: 0.65, roughness: 0.35 });
      const shellMat = new THREE.MeshStandardMaterial({ color: '#18181d', metalness: 0.62, roughness: 0.22 });
      const snareShellMat = new THREE.MeshStandardMaterial({ color: '#a1a1aa', metalness: 0.9, roughness: 0.18 });
      const batterHeadMat = new THREE.MeshStandardMaterial({ color: '#f1f1ef', roughness: 0.68, metalness: 0.02 });

      const createBronzeMat = (tint: string) =>
        new THREE.MeshStandardMaterial({
          color: tint,
          metalness: 0.86,
          roughness: 0.22,
          emissive: new THREE.Color('#000000'),
          emissiveIntensity: 0,
        });

      const addStand = (x: number, z: number, height: number, tiltTo?: [number, number, number]) => {
        const g = new THREE.Group();
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.015, height, 10), chromeMat);
        pole.position.set(x, height / 2, z);
        pole.castShadow = true;
        g.add(pole);

        for (let i = 0; i < 3; i++) {
          const a = (i * Math.PI * 2) / 3 + 0.4;
          const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0085, 0.34, 8), chromeMat);
          leg.position.set(x + Math.cos(a) * 0.13, 0.1, z + Math.sin(a) * 0.13);
          leg.rotation.z = Math.cos(a) * 0.72;
          leg.rotation.x = -Math.sin(a) * 0.72;
          g.add(leg);
        }

        if (tiltTo) {
          const start = new THREE.Vector3(x, height, z);
          const end = new THREE.Vector3(...tiltTo);
          const dir = end.clone().sub(start);
          const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0085, dir.length(), 8), chromeMat);
          arm.position.copy(start.clone().add(end).multiplyScalar(0.5));
          arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
          g.add(arm);
        }
        scene.add(g);
      };

      const rigMap = new Map<CanonicalDrumId, DrumRigNode>();
      const clickableMeshes: THREE.Object3D[] = [];
      const registerClickable = (obj: THREE.Object3D, id: CanonicalDrumId) => {
        obj.userData.drumId = id;
        clickableMeshes.push(obj);
      };

      const buildDrum = (
        id: CanonicalDrumId,
        radius: number,
        depth: number,
        tiltX: number,
        tiltZ: number,
        isSnare = false,
      ) => {
        const spec = DRUM_PIECE_MAP[id];
        const group = new THREE.Group();
        group.position.set(...spec.pos3D);
        group.rotation.set(tiltX, 0, tiltZ);

        const shell = new THREE.Mesh(
          new THREE.CylinderGeometry(radius, radius, depth, 36),
          isSnare ? snareShellMat : shellMat,
        );
        shell.castShadow = true;
        shell.receiveShadow = true;
        group.add(shell);

        const headMat = batterHeadMat.clone();
        headMat.emissive = new THREE.Color(spec.color);
        headMat.emissiveIntensity = 0.03;
        const head = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.96, radius * 0.96, 0.012, 36), headMat);
        head.position.y = depth / 2 + 0.002;
        group.add(head);
        registerClickable(head, id);
        registerClickable(shell, id);

        const hoopGeo = new THREE.TorusGeometry(radius * 1.01, 0.011, 10, 36);
        const topHoop = new THREE.Mesh(hoopGeo, chromeMat);
        topHoop.rotation.x = Math.PI / 2;
        topHoop.position.y = depth / 2;
        group.add(topHoop);

        const botHoop = new THREE.Mesh(hoopGeo, chromeMat);
        botHoop.rotation.x = Math.PI / 2;
        botHoop.position.y = -depth / 2;
        group.add(botHoop);

        const ledRing = new THREE.Mesh(
          new THREE.TorusGeometry(radius * 0.975, 0.0065, 8, 36),
          new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: 0.72 }),
        );
        ledRing.rotation.x = Math.PI / 2;
        ledRing.position.y = depth / 2 + 0.011;
        group.add(ledRing);

        const lugCount = isSnare ? 8 : 6;
        for (let i = 0; i < lugCount; i++) {
          const a = (i / lugCount) * Math.PI * 2;
          const lug = new THREE.Mesh(new THREE.CylinderGeometry(0.0065, 0.0065, depth * 0.78, 6), chromeMat);
          lug.position.set(Math.cos(a) * (radius + 0.01), 0, Math.sin(a) * (radius + 0.01));
          group.add(lug);
        }

        scene.add(group);

        if (isSnare) {
          addStand(spec.pos3D[0], spec.pos3D[2], spec.pos3D[1] - depth / 2);
        } else if (id === 'floortom') {
          for (let i = 0; i < 3; i++) {
            const a = (i * Math.PI * 2) / 3 + 0.3;
            const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, spec.pos3D[1], 8), chromeMat);
            leg.position.set(
              spec.pos3D[0] + Math.cos(a) * (radius + 0.02),
              spec.pos3D[1] / 2,
              spec.pos3D[2] + Math.sin(a) * (radius + 0.02),
            );
            scene.add(leg);
          }
        } else {
          addStand(0.02, -0.64, 0.86, [spec.pos3D[0], spec.pos3D[1] - 0.05, spec.pos3D[2]]);
        }

        rigMap.set(id, {
          id,
          group,
          glowMaterial: headMat,
          ringMesh: ledRing,
          baseY: spec.pos3D[1],
          baseRotX: tiltX,
          baseRotZ: tiltZ,
          hitEnergy: 0,
          wobbleX: 0,
          wobbleZ: 0,
          wobbleVelX: 0,
          wobbleVelZ: 0,
        });
      };

      // 1) BASS KICK DRUM
      {
        const spec = DRUM_PIECE_MAP.kick;
        const group = new THREE.Group();
        group.position.set(...spec.pos3D);
        const kickRadius = 0.34;
        const kickDepth = 0.46;

        const shell = new THREE.Mesh(new THREE.CylinderGeometry(kickRadius, kickRadius, kickDepth, 40), shellMat);
        shell.rotation.x = Math.PI / 2;
        shell.castShadow = true;
        shell.receiveShadow = true;
        group.add(shell);
        registerClickable(shell, 'kick');

        const kickHeadMat = new THREE.MeshStandardMaterial({
          color: '#141418',
          roughness: 0.48,
          metalness: 0.18,
          emissive: new THREE.Color(spec.color),
          emissiveIntensity: 0.05,
        });
        const batterHead = new THREE.Mesh(new THREE.CircleGeometry(kickRadius * 0.96, 36), kickHeadMat);
        batterHead.position.z = kickDepth / 2 + 0.003;
        group.add(batterHead);
        registerClickable(batterHead, 'kick');

        const frontHead = new THREE.Mesh(new THREE.CircleGeometry(kickRadius * 0.96, 36), kickHeadMat);
        frontHead.rotation.y = Math.PI;
        frontHead.position.z = -kickDepth / 2 - 0.003;
        group.add(frontHead);

        const hoop = new THREE.Mesh(new THREE.TorusGeometry(kickRadius, 0.016, 12, 40), darkHardwareMat);
        hoop.position.z = kickDepth / 2;
        group.add(hoop);
        const frontHoop = hoop.clone();
        frontHoop.position.z = -kickDepth / 2;
        group.add(frontHoop);

        const ledRing = new THREE.Mesh(
          new THREE.TorusGeometry(kickRadius * 0.88, 0.009, 8, 40),
          new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: 0.8 }),
        );
        ledRing.position.z = kickDepth / 2 + 0.01;
        group.add(ledRing);

        const pedalBase = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.02, 0.28), darkHardwareMat);
        pedalBase.position.set(0, -kickRadius + 0.01, kickDepth / 2 + 0.16);
        group.add(pedalBase);

        const beaterPivot = new THREE.Group();
        beaterPivot.position.set(0, -kickRadius + 0.1, kickDepth / 2 + 0.07);
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.22, 8), chromeMat);
        rod.position.y = 0.11;
        beaterPivot.add(rod);
        const feltHead = new THREE.Mesh(
          new THREE.CylinderGeometry(0.025, 0.025, 0.036, 12),
          new THREE.MeshStandardMaterial({ color: '#fafafa', roughness: 0.8 }),
        );
        feltHead.rotation.x = Math.PI / 2;
        feltHead.position.set(0, 0.22, -0.015);
        beaterPivot.add(feltHead);
        beaterPivot.rotation.x = 0.35;
        group.add(beaterPivot);

        scene.add(group);
        rigMap.set('kick', {
          id: 'kick',
          group,
          glowMaterial: kickHeadMat,
          ringMesh: ledRing,
          baseY: spec.pos3D[1],
          baseRotX: 0,
          baseRotZ: 0,
          hitEnergy: 0,
          wobbleX: 0,
          wobbleZ: 0,
          wobbleVelX: 0,
          wobbleVelZ: 0,
          beaterPivot,
        });
      }

      // 2) SNARE + 3 TOMS
      buildDrum('snare', 0.2, 0.14, 0.12, -0.05, true);
      buildDrum('tom1', 0.17, 0.19, 0.42, -0.09, false);
      buildDrum('tom2', 0.185, 0.21, 0.4, 0.09, false);
      buildDrum('floortom', 0.23, 0.38, 0.08, 0.05, false);

      // 3) HI-HAT
      {
        const spec = DRUM_PIECE_MAP.hihat;
        const group = new THREE.Group();
        group.position.set(...spec.pos3D);

        const bottomMat = createBronzeMat('#c7a04a');
        const topMat = createBronzeMat('#e0b756');
        topMat.emissive = new THREE.Color(spec.color);
        topMat.emissiveIntensity = 0.03;

        const botPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.19, 0.012, 36), bottomMat);
        botPlate.rotation.x = Math.PI;
        botPlate.position.y = -0.012;
        group.add(botPlate);

        const topPlateGroup = new THREE.Group();
        const topPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.19, 0.016, 36), topMat);
        topPlate.castShadow = true;
        topPlateGroup.add(topPlate);
        const bell = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), topMat);
        bell.position.y = 0.004;
        topPlateGroup.add(bell);
        group.add(topPlateGroup);

        registerClickable(topPlate, 'hihat');
        registerClickable(botPlate, 'hihat');

        const ledRing = new THREE.Mesh(
          new THREE.TorusGeometry(0.192, 0.006, 8, 36),
          new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: 0.72 }),
        );
        ledRing.rotation.x = Math.PI / 2;
        ledRing.position.y = 0.004;
        topPlateGroup.add(ledRing);

        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.16, 8), chromeMat);
        rod.position.y = 0.08;
        group.add(rod);

        scene.add(group);
        addStand(spec.pos3D[0], spec.pos3D[2], spec.pos3D[1] - 0.01);

        rigMap.set('hihat', {
          id: 'hihat',
          group,
          glowMaterial: topMat,
          ringMesh: ledRing,
          baseY: spec.pos3D[1],
          baseRotX: 0.08,
          baseRotZ: -0.04,
          hitEnergy: 0,
          wobbleX: 0,
          wobbleZ: 0,
          wobbleVelX: 0,
          wobbleVelZ: 0,
          topPlate: topPlateGroup,
          openTarget: 0,
          openCurrent: 0,
        });
      }

      // 4) CYMBALS
      const buildCymbal = (
        id: CanonicalDrumId,
        radius: number,
        tint: string,
        tiltX: number,
        tiltZ: number,
        standOffset: [number, number],
      ) => {
        const spec = DRUM_PIECE_MAP[id];
        const group = new THREE.Group();
        group.position.set(...spec.pos3D);
        group.rotation.set(tiltX, 0, tiltZ);

        const mat = createBronzeMat(tint);
        mat.emissive = new THREE.Color(spec.color);
        mat.emissiveIntensity = 0.03;

        const disc = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.24, radius, 0.022, 40), mat);
        disc.castShadow = true;
        group.add(disc);
        registerClickable(disc, id);

        const bell = new THREE.Mesh(
          new THREE.SphereGeometry(radius * 0.23, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2),
          mat,
        );
        bell.position.y = 0.006;
        group.add(bell);
        registerClickable(bell, id);

        const wing = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.024, 10), darkHardwareMat);
        wing.position.y = 0.036;
        group.add(wing);

        const ledRing = new THREE.Mesh(
          new THREE.TorusGeometry(radius * 1.005, 0.006, 8, 40),
          new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: 0.68 }),
        );
        ledRing.rotation.x = Math.PI / 2;
        ledRing.position.y = -0.008;
        group.add(ledRing);

        scene.add(group);
        addStand(
          spec.pos3D[0] + standOffset[0],
          spec.pos3D[2] + standOffset[1],
          spec.pos3D[1] - 0.14,
          [spec.pos3D[0], spec.pos3D[1] - 0.02, spec.pos3D[2]],
        );

        rigMap.set(id, {
          id,
          group,
          glowMaterial: mat,
          ringMesh: ledRing,
          baseY: spec.pos3D[1],
          baseRotX: tiltX,
          baseRotZ: tiltZ,
          hitEnergy: 0,
          wobbleX: 0,
          wobbleZ: 0,
          wobbleVelX: 0,
          wobbleVelZ: 0,
        });
      };

      buildCymbal('crash15', 0.24, '#e5bf5c', 0.34, -0.18, [-0.14, -0.16]);
      buildCymbal('crash17', 0.26, '#dcb049', 0.32, 0.18, [0.16, -0.18]);
      buildCymbal('ride17', 0.24, '#d1a84c', 0.28, 0.14, [0.18, -0.08]);
      buildCymbal('ride20', 0.265, '#cc9e44', 0.34, 0.2, [0.18, 0.05]);

      rigMapRef.current = rigMap;

      // --- SCULPTED 5A HICKORY DRUMSTICKS (WRIST/FULCRUM PIVOTED + WHIP MOTION TRAIL) ---
      const createHickoryStick = (side: HandSide): StickRig => {
        const wristGroup = new THREE.Group();
        const pivotGroup = new THREE.Group();
        pivotGroup.rotation.order = 'YXZ';
        wristGroup.add(pivotGroup);

        // Lathed Vic Firth 5A profile along +Y (revolved, then rotated +90° X so tip extends to +Z = STICK_TIP_LEN)
        const profile: THREE.Vector2[] = [
          new THREE.Vector2(0.0, -STICK_BUTT_LEN),
          new THREE.Vector2(0.0068, -STICK_BUTT_LEN + 0.003),
          new THREE.Vector2(0.0094, -STICK_BUTT_LEN + 0.01),
          new THREE.Vector2(0.0095, 0.025), // fulcrum zone
          new THREE.Vector2(0.0091, 0.165), // start of taper
          new THREE.Vector2(0.007, 0.248),
          new THREE.Vector2(0.0049, 0.304), // slender neck
          new THREE.Vector2(0.0076, 0.318), // acorn teardrop tip belly
          new THREE.Vector2(0.0056, 0.329),
          new THREE.Vector2(0.0, STICK_TIP_LEN),
        ];
        const woodGeo = new THREE.LatheGeometry(profile, 20);
        woodGeo.rotateX(Math.PI / 2);
        const woodMat = new THREE.MeshStandardMaterial({
          color: '#f0d3a4',
          roughness: 0.32,
          metalness: 0.05,
          emissive: new THREE.Color('#3b2814'),
          emissiveIntensity: 0.18,
        });
        const stickMesh = new THREE.Mesh(woodGeo, woodMat);
        stickMesh.castShadow = true;
        pivotGroup.add(stickMesh);

        // Matte tactile grip wrap around butt/fulcrum (readable against dark studio floor)
        const gripGeo = new THREE.CylinderGeometry(0.0102, 0.0102, 0.145, 18);
        gripGeo.rotateX(Math.PI / 2);
        const gripMat = new THREE.MeshStandardMaterial({
          color: '#2e2e36',
          roughness: 0.65,
          metalness: 0.16,
        });
        const gripMesh = new THREE.Mesh(gripGeo, gripMat);
        gripMesh.position.z = -0.058;
        pivotGroup.add(gripMesh);

        // Subtle brushed studio collar band marking the drummer's fulcrum pinch (R = vermilion, L = zinc)
        const bandGeo = new THREE.CylinderGeometry(0.0106, 0.0106, 0.012, 18);
        bandGeo.rotateX(Math.PI / 2);
        const bandMat = new THREE.MeshStandardMaterial({
          color: side === 'right' ? '#ff4d2e' : '#e4e4e7',
          roughness: 0.3,
          metalness: 0.45,
          emissive: new THREE.Color(side === 'right' ? '#ff4d2e' : '#a1a1aa'),
          emissiveIntensity: 0.25,
        });
        const bandMesh = new THREE.Mesh(bandGeo, bandMat);
        bandMesh.position.z = 0.018;
        pivotGroup.add(bandMesh);

        // Subtle curved whip motion-blur fan trailing ABOVE the tip during fast downstrokes
        const blurGeo = new THREE.RingGeometry(0.16, STICK_TIP_LEN, 14, 1, 0, 0.42);
        // Rotate RingGeometry (in XY plane, starting at +X toward +Y) into YZ plane starting at +Z rising toward +Y
        blurGeo.rotateY(-Math.PI / 2);
        const blurMat = new THREE.MeshBasicMaterial({
          color: '#f8e3be',
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const blurMesh = new THREE.Mesh(blurGeo, blurMat);
        blurMesh.visible = false;
        pivotGroup.add(blurMesh);

        scene.add(wristGroup);

        return {
          wristGroup,
          pivotGroup,
          blurMesh,
          blurMat,
          pose: {
            wristPos: new THREE.Vector3(),
            aimPos: new THREE.Vector3(),
            pitchUpRad: 0.22,
            rollRad: 0,
            yawSweepRad: 0,
            whipIntensity: 0,
          },
          smoothWrist: new THREE.Vector3(side === 'left' ? -0.34 : 0.34, 0.94, 0.14),
          smoothAim: new THREE.Vector3(side === 'left' ? -0.34 : -0.65, 0.88, -0.12),
          smoothPitch: 0.22,
          smoothYaw: 0,
          smoothRoll: 0,
          initialized: false,
        };
      };

      sticksRef.current = {
        left: createHickoryStick('left'),
        right: createHickoryStick('right'),
      };

      // --- GUITAR HERO / PARADIDDLE 3D NOTE HIGHWAY ---
      const highwayGroup = new THREE.Group();

      // Matte translucent dark glass fretboard
      const runway = new THREE.Mesh(
        new THREE.PlaneGeometry(HW_WIDTH, HW_LEN),
        new THREE.MeshBasicMaterial({
          color: '#0a0a0e',
          transparent: true,
          opacity: 0.78,
          side: THREE.DoubleSide,
        }),
      );
      runway.position.set(0.03, (HW_Y_NEAR + HW_Y_FAR) / 2, (HW_Z_NEAR + HW_Z_FAR) / 2);
      runway.rotation.x = -Math.PI / 2 + SLOPE_ANGLE;
      highwayGroup.add(runway);

      // Clean highway side rails
      [-HW_WIDTH / 2 + 0.03, HW_WIDTH / 2 + 0.03].forEach((rx) => {
        const railGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(rx, HW_Y_NEAR + 0.015, HW_Z_NEAR),
          new THREE.Vector3(rx, HW_Y_FAR + 0.015, HW_Z_FAR),
        ]);
        highwayGroup.add(
          new THREE.Line(railGeo, new THREE.LineBasicMaterial({ color: '#52525b', transparent: true, opacity: 0.7 })),
        );
      });

      // Lane rails
      DRUM_PIECES.forEach((piece) => {
        if (piece.id === 'kick') return;
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(piece.highwayX, HW_Y_NEAR + 0.01, HW_Z_NEAR),
          new THREE.Vector3(piece.highwayX, HW_Y_FAR + 0.01, HW_Z_FAR),
        ]);
        highwayGroup.add(
          new THREE.Line(
            lineGeo,
            new THREE.LineBasicMaterial({ color: piece.color, transparent: true, opacity: 0.24 }),
          ),
        );
      });

      // Strike Judgment Bar (flashes fiery orange-white on Kick hits!)
      const strikeBarMat = new THREE.MeshBasicMaterial({
        color: '#f4f4f5',
        transparent: true,
        opacity: 0.88,
      });
      strikeBarMatRef.current = strikeBarMat;
      const hitLine = new THREE.Mesh(new THREE.BoxGeometry(HW_WIDTH + 0.06, 0.022, 0.05), strikeBarMat);
      hitLine.position.set(0.03, HW_Y_NEAR + 0.012, HW_Z_NEAR);
      highwayGroup.add(hitLine);

      // Guitar Hero 3D Receptor Cups + Rising Energy Hit Flames on each lane!
      const receptorMap = new Map<CanonicalDrumId, ReceptorRig>();
      DRUM_PIECES.forEach((piece) => {
        if (piece.id === 'kick') return;
        const g = new THREE.Group();
        g.position.set(piece.highwayX, HW_Y_NEAR + 0.022, HW_Z_NEAR);

        // Outer metallic ring
        const outerMat = new THREE.MeshBasicMaterial({
          color: piece.color,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
        });
        const outerRing = new THREE.Mesh(new THREE.RingGeometry(0.056, 0.088, 24), outerMat);
        outerRing.rotation.x = -Math.PI / 2 + SLOPE_ANGLE;
        g.add(outerRing);

        // Inner glowing target core (flashes bright white on hit!)
        const coreMat = new THREE.MeshBasicMaterial({
          color: '#ffffff',
          transparent: true,
          opacity: 0.14,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const coreDisc = new THREE.Mesh(new THREE.CircleGeometry(0.056, 20), coreMat);
        coreDisc.rotation.x = -Math.PI / 2 + SLOPE_ANGLE;
        coreDisc.position.y = 0.002;
        g.add(coreDisc);

        // Guitar Hero Vertical Hit Flame (outer color aura + inner white-hot flame cone!)
        const flameGroup = new THREE.Group();
        flameGroup.visible = false;
        const flameOuterMat = new THREE.MeshBasicMaterial({
          color: piece.color,
          transparent: true,
          opacity: 0.0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const outerCone = new THREE.Mesh(new THREE.ConeGeometry(0.115, 0.48, 16, 1, true), flameOuterMat);
        outerCone.position.y = 0.24;
        flameGroup.add(outerCone);

        const flameCoreMat = new THREE.MeshBasicMaterial({
          color: '#ffffff',
          transparent: true,
          opacity: 0.0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const innerCone = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.34, 12, 1, true), flameCoreMat);
        innerCone.position.y = 0.17;
        flameGroup.add(innerCone);

        g.add(flameGroup);
        highwayGroup.add(g);

        receptorMap.set(piece.id, {
          group: g,
          outerMat,
          coreMat,
          flameGroup,
          flameOuterMat,
          flameCoreMat,
          baseY: HW_Y_NEAR + 0.022,
          flash: 0,
        });
      });
      receptorMapRef.current = receptorMap;

      // Pool of Beat / Measure Fret Bars gliding down the highway (like Guitar Hero!)
      const FRET_POOL_SIZE = 24;
      const fretPool: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];
      const fretGeo = new THREE.BoxGeometry(HW_WIDTH - 0.04, 0.004, 0.018);
      for (let i = 0; i < FRET_POOL_SIZE; i++) {
        const mat = new THREE.MeshBasicMaterial({
          color: '#52525b',
          transparent: true,
          opacity: 0.35,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(fretGeo, mat);
        mesh.visible = false;
        highwayGroup.add(mesh);
        fretPool.push({ mesh, mat });
      }

      // Pool of 2-Layer Beveled Guitar Hero Note Gems + Kick Bars
      const NOTE_POOL_SIZE = 160;
      const gemBaseGeo = new THREE.CylinderGeometry(0.072, 0.09, 0.036, 20);
      const gemCapGeo = new THREE.CylinderGeometry(0.042, 0.048, 0.016, 16);
      const kickBarGeo = new THREE.BoxGeometry(HW_WIDTH - 0.1, 0.028, 0.068);
      const notePool: Array<{
        group: THREE.Group;
        mat: THREE.MeshStandardMaterial;
        capMat?: THREE.MeshBasicMaterial;
        isKick: boolean;
      }> = [];

      for (let i = 0; i < NOTE_POOL_SIZE; i++) {
        const isKick = i < 45;
        const group = new THREE.Group();
        const mat = new THREE.MeshStandardMaterial({
          color: '#ffffff',
          emissive: '#ffffff',
          emissiveIntensity: 0.58,
          roughness: 0.22,
          metalness: 0.32,
          transparent: true,
          opacity: 0.98,
        });
        if (isKick) {
          const bar = new THREE.Mesh(kickBarGeo, mat);
          group.add(bar);
          group.visible = false;
          highwayGroup.add(group);
          notePool.push({ group, mat, isKick: true });
        } else {
          const base = new THREE.Mesh(gemBaseGeo, mat);
          group.add(base);
          const capMat = new THREE.MeshBasicMaterial({
            color: '#ffffff',
            transparent: true,
            opacity: 0.92,
          });
          const cap = new THREE.Mesh(gemCapGeo, capMat);
          cap.position.y = 0.022;
          group.add(cap);
          group.visible = false;
          highwayGroup.add(group);
          notePool.push({ group, mat, capMat, isKick: false });
        }
      }

      scene.add(highwayGroup);

      // --- POINTER / RAYCASTING + ORBIT CAMERA ---
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let isDragging = false;
      let dragMoved = false;
      let prevX = 0;
      let prevY = 0;

      const updatePointer = (e: PointerEvent) => {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      };

      const onPointerDown = (e: PointerEvent) => {
        updatePointer(e);
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(clickableMeshes, false);
        if (hits.length > 0) {
          const hitObj = hits[0];
          const drumId = hitObj.object.userData.drumId as CanonicalDrumId | undefined;
          if (drumId) {
            const spec = DRUM_PIECE_MAP[drumId];
            const actualId: CanonicalDrumId = drumId === 'hihat' && e.shiftKey ? 'hihat_open' : drumId;
            const distFromCenter = hitObj.point.distanceTo(new THREE.Vector3(...spec.pos3D));
            const vel = Math.round(Math.max(78, Math.min(126, 124 - distFromCenter * 85)));
            onPadHitRef.current(actualId, vel);
            return;
          }
        }
        isDragging = true;
        dragMoved = false;
        prevX = e.clientX;
        prevY = e.clientY;
      };

      const onPointerMove = (e: PointerEvent) => {
        updatePointer(e);
        if (isDragging) {
          const dx = e.clientX - prevX;
          const dy = e.clientY - prevY;
          if (Math.abs(dx) + Math.abs(dy) > 3) dragMoved = true;
          prevX = e.clientX;
          prevY = e.clientY;
          camOrbitRef.current.targetTheta -= dx * 0.0075;
          camOrbitRef.current.targetPhi = Math.max(
            0.12,
            Math.min(1.38, camOrbitRef.current.targetPhi + dy * 0.006),
          );
          return;
        }
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(clickableMeshes, false);
        const found = (hits[0]?.object.userData.drumId as CanonicalDrumId | undefined) ?? null;
        setHoveredPiece(found);
        renderer.domElement.style.cursor = found ? 'pointer' : 'grab';
      };

      const onPointerUp = () => {
        if (isDragging && dragMoved) setCameraPreset('orbit');
        isDragging = false;
      };

      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        camOrbitRef.current.targetRadius = Math.max(
          1.35,
          Math.min(4.6, camOrbitRef.current.targetRadius + e.deltaY * 0.002),
        );
      };

      renderer.domElement.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

      const resizeObserver = new ResizeObserver(() => {
        if (!container) return;
        const w = Math.max(1, container.clientWidth);
        const h = Math.max(1, container.clientHeight);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      });
      resizeObserver.observe(container);

      // --- 60/120FPS RENDER & ANIMATION LOOP ---
      let rafId = 0;
      let lastTs = performance.now();

      const animate = (now: number) => {
        rafId = requestAnimationFrame(animate);
        const dt = Math.min(0.05, (now - lastTs) / 1000);
        lastTs = now;

        const orb = camOrbitRef.current;
        const camLerp = 1 - Math.exp(-dt * 9);
        orb.theta += (orb.targetTheta - orb.theta) * camLerp;
        orb.phi += (orb.targetPhi - orb.phi) * camLerp;
        orb.radius += (orb.targetRadius - orb.radius) * camLerp;
        orb.lookAt.lerp(orb.targetLookAt, camLerp);

        camera.position.set(
          orb.lookAt.x + orb.radius * Math.sin(orb.theta) * Math.cos(orb.phi),
          orb.lookAt.y + orb.radius * Math.sin(orb.phi),
          orb.lookAt.z + orb.radius * Math.cos(orb.theta) * Math.cos(orb.phi),
        );
        camera.lookAt(orb.lookAt);

        if (kickLightRef.current) {
          kickLightRef.current.intensity = Math.max(0.25, kickLightRef.current.intensity * Math.exp(-dt * 12));
        }

        // Kick strike-bar flash decay
        strikeBarFlashRef.current = Math.max(0, strikeBarFlashRef.current * Math.exp(-dt * 14));
        if (strikeBarMatRef.current) {
          const f = strikeBarFlashRef.current;
          strikeBarMatRef.current.color.setRGB(
            0.95 + f * 0.05,
            0.95 - f * 0.42,
            0.96 - f * 0.85,
          );
          strikeBarMatRef.current.opacity = 0.84 + f * 0.16;
        }

        // Guitar Hero receptor recoil + rising energy flame decay
        receptorMap.forEach((rec) => {
          rec.flash = Math.max(0, rec.flash * Math.exp(-dt * 12.5));
          const f = rec.flash;
          // Punch downward slightly on impact then spring back up
          rec.group.position.y = rec.baseY - f * 0.022;
          const sc = 1 + f * 0.24;
          rec.group.scale.set(sc, 1, sc);
          rec.coreMat.opacity = 0.12 + f * 0.88;

          if (f > 0.03) {
            rec.flameGroup.visible = true;
            const flameH = 0.35 + f * 1.15;
            const flameW = 0.75 + f * 0.48;
            rec.flameGroup.scale.set(flameW, flameH, flameW);
            rec.flameGroup.rotation.y += dt * 11;
            rec.flameOuterMat.opacity = Math.min(0.88, f * 0.92);
            rec.flameCoreMat.opacity = Math.min(0.95, f * 1.1);
          } else {
            rec.flameGroup.visible = false;
          }
        });

        // Drum kit physics & head glow
        const curTime = visualTimeRef.current;
        const sched = drummerScheduleRef.current;

        rigMap.forEach((rig) => {
          rig.hitEnergy = Math.max(0, rig.hitEnergy * Math.exp(-dt * 13));
          rig.glowMaterial.emissiveIntensity = 0.03 + rig.hitEnergy * 1.45;
          const ringMat = rig.ringMesh.material as THREE.MeshBasicMaterial;
          ringMat.opacity = Math.min(1, 0.55 + rig.hitEnergy * 0.45);

          if (rig.id === 'kick') {
            const s = 1 + rig.hitEnergy * 0.048;
            rig.group.scale.set(s, s, 1 - rig.hitEnergy * 0.035);
            if (rig.beaterPivot) {
              rig.beaterPivot.rotation.x = evaluateKickBeaterAngle(
                sched.kickTimes,
                sched.kickVels,
                curTime,
                isPlayingRef.current,
                playModeRef.current,
                rig.hitEnergy,
              );
            }
          } else if (rig.id === 'hihat') {
            const targetOpen = rig.openTarget ?? 0;
            rig.openCurrent =
              (rig.openCurrent ?? 0) + (targetOpen - (rig.openCurrent ?? 0)) * (1 - Math.exp(-dt * 20));
            if (rig.topPlate) rig.topPlate.position.y = rig.openCurrent;
            const k = 44;
            const damp = 5.6;
            rig.wobbleVelX += (-k * rig.wobbleX - damp * rig.wobbleVelX) * dt;
            rig.wobbleVelZ += (-k * rig.wobbleZ - damp * rig.wobbleVelZ) * dt;
            rig.wobbleX += rig.wobbleVelX * dt;
            rig.wobbleZ += rig.wobbleVelZ * dt;
            rig.group.rotation.set(rig.baseRotX + rig.wobbleX * 0.12, 0, rig.baseRotZ + rig.wobbleZ * 0.12);
          } else if (DRUM_PIECE_MAP[rig.id].kind === 'cymbal') {
            const k = 30;
            const damp = 3.4;
            rig.wobbleVelX += (-k * rig.wobbleX - damp * rig.wobbleVelX) * dt;
            rig.wobbleVelZ += (-k * rig.wobbleZ - damp * rig.wobbleVelZ) * dt;
            rig.wobbleX += rig.wobbleVelX * dt;
            rig.wobbleZ += rig.wobbleVelZ * dt;
            rig.group.rotation.set(rig.baseRotX + rig.wobbleX * 0.18, 0, rig.baseRotZ + rig.wobbleZ * 0.18);
          } else {
            rig.group.position.y = rig.baseY - rig.hitEnergy * 0.02;
            const s = 1 + rig.hitEnergy * 0.026;
            rig.group.scale.set(s, 1, s);
          }
        });

        // Biomechanical Drummer Stick Kinematics (Crossed Hi-Hat, R-L-R-L Alternation, Moeller Whip & Rebound!)
        const evs = eventsRef.current;
        const muted = mutedLanesRef.current;
        const sticks = sticksRef.current;
        const wallSec = now / 1000;

        if (sticks) {
          sticks.left.wristGroup.visible = showSticksRef.current;
          sticks.right.wristGroup.visible = showSticksRef.current;

          if (showSticksRef.current) {
            const posFollow = 1 - Math.exp(-dt * 42);
            const rotFollow = 1 - Math.exp(-dt * 54);

            (['left', 'right'] as const).forEach((side) => {
              const st = sticks[side];
              const handSchedule = side === 'left' ? sched.left : sched.right;
              const manual = manualStrikesRef.current[side];

              evaluateHandPose(
                side,
                handSchedule,
                curTime,
                wallSec,
                bpmRef.current,
                isPlayingRef.current,
                playModeRef.current,
                manual,
                st.pose,
              );

              if (!st.initialized) {
                st.smoothWrist.copy(st.pose.wristPos);
                st.smoothAim.copy(st.pose.aimPos);
                st.smoothPitch = st.pose.pitchUpRad;
                st.smoothYaw = st.pose.yawSweepRad;
                st.smoothRoll = st.pose.rollRad;
                st.initialized = true;
              } else {
                st.smoothWrist.lerp(st.pose.wristPos, posFollow);
                st.smoothAim.lerp(st.pose.aimPos, posFollow);
                st.smoothPitch += (st.pose.pitchUpRad - st.smoothPitch) * rotFollow;
                st.smoothYaw += (st.pose.yawSweepRad - st.smoothYaw) * rotFollow;
                st.smoothRoll += (st.pose.rollRad - st.smoothRoll) * rotFollow;
              }

              st.wristGroup.position.copy(st.smoothWrist);
              st.wristGroup.lookAt(st.smoothAim);
              // Negative local X swings +Z stick tip UP above drumhead; 0 = exact contact on surface!
              st.pivotGroup.rotation.set(-st.smoothPitch, -st.smoothYaw, st.smoothRoll);

              // Subtle whip motion-blur fan during fast high-velocity downstrokes
              const whip = st.pose.whipIntensity;
              if (whip > 0.08) {
                st.blurMesh.visible = true;
                st.blurMat.opacity = Math.min(0.28, whip * 0.28);
              } else {
                st.blurMesh.visible = false;
              }
            });
          }
        }

        // Shockwave rings
        const pulses = pulsesRef.current;
        for (let i = pulses.length - 1; i >= 0; i--) {
          const p = pulses[i];
          p.age += dt;
          if (p.age >= p.maxAge) {
            scene.remove(p.mesh);
            p.mesh.geometry.dispose();
            p.mat.dispose();
            pulses.splice(i, 1);
          } else {
            const frac = p.age / p.maxAge;
            const s = 1 + frac * p.maxScale;
            p.mesh.scale.set(s, s, s);
            p.mat.opacity = (1 - frac) * 0.9;
          }
        }

        // Guitar Hero Sparks
        const sparks = sparksRef.current;
        for (let i = sparks.length - 1; i >= 0; i--) {
          const sp = sparks[i];
          sp.age += dt;
          if (sp.age >= sp.maxAge) {
            scene.remove(sp.mesh);
            sp.mat.dispose();
            sparks.splice(i, 1);
          } else {
            sp.vel.y -= 5.8 * dt; // gravity
            sp.mesh.position.addScaledVector(sp.vel, dt);
            const life = 1 - sp.age / sp.maxAge;
            sp.mat.opacity = life;
            const s = Math.max(0.15, life);
            sp.mesh.scale.set(s, s, s);
          }
        }

        // --- UPDATE 3D NOTE HIGHWAY (ZERO OVERSHOOT PAST THE STRIKE BAR!) ---
        highwayGroup.visible = showHighwayRef.current;
        if (showHighwayRef.current) {
          const lookAhead = highwaySpeedRef.current;

          // 1) Beat / Measure Fret Lines
          const safeBpm = Math.max(40, Math.min(260, bpmRef.current || 120));
          const beatSec = 60 / safeBpm;
          const firstBeatIdx = Math.ceil(curTime / beatSec);
          for (let i = 0; i < FRET_POOL_SIZE; i++) {
            const bIdx = firstBeatIdx + i;
            const bTime = bIdx * beatSec;
            const delta = bTime - curTime;
            if (delta < 0 || delta > lookAhead) {
              fretPool[i].mesh.visible = false;
              continue;
            }
            const frac = delta / lookAhead;
            const z = HW_Z_NEAR + frac * (HW_Z_FAR - HW_Z_NEAR);
            const y = HW_Y_NEAR + frac * (HW_Y_FAR - HW_Y_NEAR) + 0.008;
            const isBar = bIdx % 4 === 0;
            fretPool[i].mesh.visible = true;
            fretPool[i].mesh.position.set(0.03, y, z);
            fretPool[i].mesh.rotation.x = SLOPE_ANGLE;
            fretPool[i].mesh.scale.set(1, isBar ? 1.8 : 0.8, isBar ? 1.5 : 0.8);
            fretPool[i].mat.color.set(isBar ? '#71717a' : '#27272a');
            fretPool[i].mat.opacity = (isBar ? 0.55 : 0.3) * (frac > 0.85 ? (1 - frac) / 0.15 : 1);
          }

          // 2) Notes on Highway — STRICTLY STOP AT delta >= 0 so gems NEVER pass past the white bar!
          let kickIdx = 0;
          let gemIdx = 45;
          for (let i = 0; i < NOTE_POOL_SIZE; i++) {
            notePool[i].group.visible = false;
          }

          // In Play Mode allow tiny 0.025s grace right ON the bar; in Preview hide strictly at delta <= 0
          const minDelta = playModeRef.current ? -0.025 : 0.0;

          let lo = 0;
          let hi = evs.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (evs[mid].time < curTime + minDelta) lo = mid + 1;
            else hi = mid;
          }

          for (let i = lo; i < evs.length; i++) {
            const ev = evs[i];
            const delta = ev.time - curTime;
            if (delta > lookAhead) break;
            if (delta < minDelta) continue;
            if (muted.has(ev.instrument)) continue;
            if (playModeRef.current && hitNoteIdsRef.current.has(ev.id)) continue;

            // Clamp frac >= 0 so even during playMode 25ms grace it stays locked right ON the strike bar
            const frac = Math.max(0, delta / lookAhead);
            const z = HW_Z_NEAR + frac * (HW_Z_FAR - HW_Z_NEAR);
            const y = HW_Y_NEAR + frac * (HW_Y_FAR - HW_Y_NEAR) + 0.03;
            const spec = DRUM_PIECE_MAP[ev.instrument];
            const fadeFar = frac > 0.86 ? (1 - frac) / 0.14 : 1.0;

            if (ev.instrument === 'kick') {
              if (kickIdx >= 45) continue;
              const slot = notePool[kickIdx++];
              slot.group.visible = true;
              slot.group.position.set(0.03, y - 0.008, z);
              slot.group.rotation.x = SLOPE_ANGLE;
              slot.mat.color.set(spec.color);
              slot.mat.emissive.set(spec.color);
              slot.mat.emissiveIntensity = delta < 0.05 ? 1.55 : 0.65;
              slot.mat.opacity = fadeFar * 0.96;
            } else {
              if (gemIdx >= NOTE_POOL_SIZE) continue;
              const slot = notePool[gemIdx++];
              slot.group.visible = true;
              slot.group.position.set(spec.highwayX, y, z);
              slot.group.rotation.x = SLOPE_ANGLE;
              const scaleVel = 0.88 + (ev.velocity / 127) * 0.28;
              slot.group.scale.set(
                ev.instrument === 'hihat_open' ? scaleVel * 1.18 : scaleVel,
                1,
                scaleVel,
              );
              slot.mat.color.set(spec.color);
              slot.mat.emissive.set(spec.color);
              slot.mat.emissiveIntensity = delta < 0.05 ? 1.6 : 0.62;
              slot.mat.opacity = fadeFar * 0.98;
              if (slot.capMat) slot.capMat.opacity = fadeFar * 0.94;
            }
          }
        }

        renderer.render(scene, camera);
      };

      rafId = requestAnimationFrame(animate);

      return () => {
        cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        renderer.domElement.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        renderer.domElement.removeEventListener('wheel', onWheel);
        renderer.dispose();
      };
    }, []);

    const accuracy =
      playScore.perfect + playScore.good + playScore.miss > 0
        ? Math.round(
            ((playScore.perfect + playScore.good * 0.65) /
              (playScore.perfect + playScore.good + playScore.miss)) *
              100,
          )
        : 100;

    return (
      <div className="relative w-full h-full bg-[#070709] overflow-hidden select-none">
        <div ref={mountRef} className="w-full h-full" />

        {/* Minimal Matte Pro-Audio Top HUD */}
        <div className="absolute top-3 left-3 right-3 flex items-start justify-between gap-2 z-10 pointer-events-none">
          <div className="flex flex-wrap items-center gap-1.5 pointer-events-auto">
            <div className="flex items-center bg-[#111114]/85 backdrop-blur-md border border-white/[0.08] rounded-md p-0.5">
              <Camera className="w-3.5 h-3.5 text-zinc-400 mx-1.5 shrink-0" />
              {(
                [
                  ['pov', 'POV'],
                  ['overhead', 'Topo'],
                  ['front', 'Palco'],
                  ['orbit', 'Livre'],
                ] as Array<[CameraPreset, string]>
              ).map(([preset, label]) => (
                <button
                  key={preset}
                  onClick={() => setCameraPreset(preset)}
                  className={`px-2 py-1 text-[11px] font-medium rounded whitespace-nowrap transition ${
                    cameraPreset === preset
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              onClick={() => setShowHighway((v) => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[11px] font-medium border backdrop-blur-md whitespace-nowrap transition ${
                showHighway
                  ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                  : 'bg-[#111114]/85 border-white/[0.08] text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Highway
            </button>

            <button
              onClick={() => setShowSticks((v) => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[11px] font-medium border backdrop-blur-md whitespace-nowrap transition ${
                showSticks
                  ? 'bg-zinc-800/95 border-white/15 text-zinc-100'
                  : 'bg-[#111114]/85 border-white/[0.08] text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Wand2 className="w-3.5 h-3.5" />
              Baquetas
            </button>

            {showHighway && (
              <div className="hidden sm:flex items-center gap-1.5 bg-[#111114]/85 backdrop-blur-md border border-white/[0.08] rounded-md px-2 py-1">
                <Gauge className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <input
                  type="range"
                  min={0.9}
                  max={3.0}
                  step={0.05}
                  value={3.9 - highwaySpeed}
                  onChange={(e) => setHighwaySpeed(Number((3.9 - parseFloat(e.target.value)).toFixed(2)))}
                  className="w-14 h-1 cursor-pointer"
                  title="Velocidade da Note Highway"
                />
              </div>
            )}

            {hideTransportDock && (
              <button
                onClick={() => setShowPads((v) => !v)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[11px] font-medium border backdrop-blur-md whitespace-nowrap transition ${
                  showPads
                    ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                    : 'bg-[#111114]/85 border-white/[0.08] text-zinc-400 hover:text-zinc-100'
                }`}
                title={showPads ? 'Ocultar pads de bateria' : 'Mostrar pads de bateria'}
              >
                <Keyboard className="w-3.5 h-3.5" />
                Pads
              </button>
            )}
          </div>

          {!softPreview && (
            <div className="flex flex-col items-end gap-2 pointer-events-auto shrink-0">
              <button
                onClick={onTogglePlayMode}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] font-semibold border backdrop-blur-md whitespace-nowrap transition ${
                  playMode
                    ? 'bg-[#ff4d2e] border-[#ff4d2e] text-white'
                    : 'bg-[#111114]/85 border-white/[0.1] text-zinc-200 hover:border-white/25 hover:text-white'
                }`}
              >
                <Gamepad2 className="w-3.5 h-3.5" />
                {playMode ? 'Modo Jogar Ativo' : 'Modo Jogar'}
              </button>

              {playMode && (
                <div className="bg-[#111114]/92 backdrop-blur-md border border-white/10 rounded-lg px-3 py-2 text-right min-w-[168px]">
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="text-[10px] uppercase tracking-wider text-zinc-500">Score</span>
                    <span className="font-mono tabular-nums text-base font-bold text-white">
                      {playScore.score.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-4 mt-0.5 text-[11px]">
                    <span className="text-amber-400 font-mono font-semibold">{playScore.combo}x</span>
                    <span className="font-mono tabular-nums text-zinc-200">{accuracy}%</span>
                  </div>
                  <div className="flex justify-end gap-2 mt-1 text-[10px] font-mono text-zinc-500">
                    <span className="text-emerald-400">P {playScore.perfect}</span>
                    <span className="text-zinc-300">G {playScore.good}</span>
                    <span className="text-rose-400">M {playScore.miss}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Play Mode Judgment Callout */}
        {playMode &&
          playScore.lastJudgment &&
          Date.now() - playScore.lastJudgment.timestamp < 650 && (
            <div className="pointer-events-none absolute top-16 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center">
              <span
                className="font-black text-xl tracking-[0.2em] drop-shadow-[0_2px_12px_rgba(0,0,0,0.95)]"
                style={{ color: playScore.lastJudgment.color }}
              >
                {playScore.lastJudgment.text}
              </span>
            </div>
          )}

        {/* Hover Piece Indicator */}
        {hoveredPiece && (
          <div
            className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-10 bg-[#111114]/92 border border-white/10 backdrop-blur-md px-2.5 py-1 rounded-md flex items-center gap-2 text-[11px] transition-all ${
              hideTransportDock
                ? showPads
                  ? 'bottom-[62px]'
                  : 'bottom-3'
                : showPads
                  ? 'bottom-[116px]'
                  : 'bottom-16'
            }`}
          >
            <span
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: DRUM_PIECE_MAP[hoveredPiece].color }}
            />
            <span className="font-medium text-zinc-100">{DRUM_PIECE_MAP[hoveredPiece].label}</span>
            <span className="text-zinc-500 font-mono text-[10px]">
              {DRUM_PIECE_MAP[hoveredPiece].keyDisplay}
            </span>
          </div>
        )}

        {/* Bottom-Center Dock: Optional Tactile Drum Pads + Primary Transport Controls */}
        {(showPads || !hideTransportDock) && (
        <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-1.5 max-w-[97%]">
          {showPads && (
            <div className="flex items-center gap-1 bg-[#111114]/90 backdrop-blur-md border border-white/[0.09] rounded-lg px-1.5 py-1 max-w-full overflow-x-auto shadow-[0_6px_24px_rgba(0,0,0,0.55)]">
              {DRUM_PIECES.map((piece) => (
                <button
                  key={piece.id}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onPadHit(piece.id, 114);
                  }}
                  className="group flex flex-col items-center justify-center px-2.5 py-1 rounded bg-[#18181c] hover:bg-[#222228] border border-white/[0.06] active:scale-95 transition min-w-[50px]"
                  style={{ borderBottomWidth: '2px', borderBottomColor: piece.color }}
                  title={`${piece.label} (${piece.keyDisplay})`}
                >
                  <span className="text-[10px] font-semibold tracking-tight text-zinc-200">
                    {piece.shortLabel}
                  </span>
                  <span className="text-[9px] font-mono text-zinc-500 group-hover:text-zinc-300">
                    {piece.keyDisplay === 'SPACE' ? 'SPC' : piece.keyDisplay}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Primary Transport, Speed, Difficulty & Pads Toggle Dock */}
          {!hideTransportDock && (
          <div className="flex items-center gap-2 bg-[#111114]/92 backdrop-blur-md border border-white/[0.1] rounded-xl px-2 py-1.5 max-w-full overflow-x-auto shadow-[0_8px_28px_rgba(0,0,0,0.65)]">
            {/* Play / Pause / Stop / Restart */}
            <div className="flex items-center bg-[#09090b] border border-white/[0.08] rounded-md p-0.5 gap-0.5 shrink-0">
              <button
                onClick={onSeekStart}
                className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition"
                title="Voltar ao início"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={onTogglePlay}
                disabled={stemsLoading}
                className={`px-3 py-1 rounded flex items-center gap-1.5 text-[11px] font-semibold transition disabled:opacity-40 ${
                  isPlaying
                    ? 'bg-[#ff4d2e] text-white'
                    : 'bg-zinc-100 text-zinc-950 hover:bg-white'
                }`}
                title="Play / Pause (Espaço ou P)"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                <span>{isPlaying ? 'Pausar' : 'Tocar'}</span>
              </button>
              <button
                onClick={onStop}
                className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition"
                title="Parar"
              >
                <Square className="w-3 h-3 fill-current" />
              </button>
            </div>

            {/* Time Readout */}
            <div className="flex items-center bg-[#09090b] border border-white/[0.08] rounded-md px-2.5 py-1 font-mono tabular-nums text-[11px] text-zinc-200 shrink-0">
              <span>{formatStageTime(displayTime)}</span>
              <span className="text-zinc-600 mx-1">/</span>
              <span className="text-zinc-500">{formatStageTime(duration)}</span>
            </div>

            {/* Playback Speed */}
            <select
              value={playbackRate}
              onChange={(e) => onChangePlaybackRate(parseFloat(e.target.value))}
              className="bg-[#09090b] border border-white/[0.08] rounded-md px-2 py-1 text-[11px] font-mono text-zinc-200 focus:outline-none hover:border-white/20 transition shrink-0"
              title="Velocidade da reprodução"
            >
              <option value={0.5}>0.50×</option>
              <option value={0.75}>0.75×</option>
              <option value={0.9}>0.90×</option>
              <option value={1.0}>1.00×</option>
              <option value={1.15}>1.15×</option>
              <option value={1.25}>1.25×</option>
            </select>

            {/* Difficulty Segmented Control */}
            <div className="flex items-center bg-[#09090b] border border-white/[0.08] rounded-md p-0.5 shrink-0">
              {availableDifficulties.map((d) => (
                <button
                  key={d}
                  onClick={() => onChangeDifficulty(d)}
                  className={`px-2 py-1 rounded text-[11px] font-medium transition ${
                    difficulty === d ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>

            <div className="w-px h-5 bg-white/[0.08] shrink-0" />

            {/* Toggle Drum Pads Strip */}
            <button
              onClick={() => setShowPads((v) => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium border transition shrink-0 ${
                showPads
                  ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                  : 'bg-[#09090b] border-white/[0.08] text-zinc-300 hover:text-white hover:border-white/20'
              }`}
              title={showPads ? 'Ocultar pads de bateria' : 'Mostrar pads de bateria na tela'}
            >
              <Keyboard className="w-3.5 h-3.5" />
              <span>Pads</span>
            </button>
          </div>
          )}
        </div>
        )}
      </div>
    );
  },
);

DrumStage3D.displayName = 'DrumStage3D';
