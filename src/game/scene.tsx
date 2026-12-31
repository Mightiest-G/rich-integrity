import { useAnimations, useGLTF } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { Component, Fragment, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { clone as cloneSkeleton } from "three/addons/utils/SkeletonUtils.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptSimplifier } from "meshoptimizer";
import { ENCOUNTERS, ENEMY_META, POND, REGION_META, SPOTS, inDeepWater } from "./data.ts";
import { ASSET_BASE, assetUrl } from "./assets.ts";
import { consumeTaps, joy, look as lookJoy, setProbe, steerAxis, throttleAxis } from "./input.ts";
import { BattleFx } from "./fx.tsx";
import { advanceClock, camPunch, fxLog, hitStopNow, hits, spawnFx, spawnHit, useBladeTrail } from "./fxCore.ts";
import { COMBO_RUN_SPEED, COMBO_TURN_MS, ORBIT_DEFAULT, PARTY_SLOTS as SLOT_BY_ID, PUSHER_COMBO, anchors, arenaPoint, comboContacts, comboRun, joinBlendEase, lastComboContactSeq, orbit, orbitBy, playAct, recenterOrbit, resetSim, shouldArmJoinBlend, sim, tickSimTimers, watchDelta, zoomBy } from "./sim.ts";
import { GUARDS, movementBlocked, tryEncounter, tryExit, tryGuardEncounter, useGame } from "./store.ts";
import type { CriticalAssetId } from "./assetGate.ts";
import type { RegionId } from "./types.ts";

declare global {
  interface Window {
    __partyReady?: number;
    __controlsTest?: {
      getYaw: () => number;
      getSpeed: () => number;
      getX?: () => number;
      getZ?: () => number;
      setKeys?: (codes: string[]) => void;
      setSteer?: (v: number) => void;
      setThrottle?: (v: number) => void;
      orbit?: (dYaw: number, dPitch: number) => void;
      zoom?: (factor: number) => void;
      recenter?: () => void;
      getFade?: () => Record<string, number>;
      decimated?: () => { name: string; from: number; to: number }[];
      setTimeScale?: (k: number) => void;
      getFx?: () => { kind: string; at: number }[];
      getClock?: () => number;
      weapon?: unknown;
      arena?: (id: string) => [number, number, number] | undefined;
      foes?: () => string[];
      getOrbit?: () => { yaw: number; pitch: number; dist: number };
      act?: (who: string, clip: string, ms: number, target?: [number, number, number]) => void;
      getClip?: (who: string) => string;
      setPos?: (x: number, z: number, yaw?: number) => void;
      setRegion?: (id: string) => void;
    };
  }
}

const desired = new THREE.Vector3();
const look = new THREE.Vector3();

const BOUNDS: Record<RegionId, { minX: number; maxX: number; minZ: number; maxZ: number }> = {
  forest: { minX: -8, maxX: 8, minZ: -32, maxZ: 14 },
  pond: { minX: -8, maxX: 8, minZ: -32, maxZ: 14 },
  grass: { minX: -8, maxX: 8, minZ: -32, maxZ: 14 },
  castle: { minX: -3.3, maxX: 3.3, minZ: -32, maxZ: 14 },
};

function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Party files are the only ones the title waits on.
// models-v2 is a drop-in mirror of models/ (meshoptimizer 1.3). drei's bundled
// decoder is older and overwrites extendLoader, so useMeshopt stays false and
// the R2 decoder is installed instead. sword.glb still needs KTX2/Basis;
// detectSupport before the first compressed texture.
const MESHOPT_SRC = `${ASSET_BASE}/meshopt_decoder.js`;

type MeshoptDecoderApi = {
  supported: boolean;
  ready: Promise<void>;
  useWorkers: (count: number) => void;
};

function meshoptOnWindow(): MeshoptDecoderApi | null {
  const d = (window as Window & { MeshoptDecoder?: MeshoptDecoderApi }).MeshoptDecoder;
  return d?.supported ? d : null;
}

let meshoptLoad: Promise<MeshoptDecoderApi> | null = null;
// Round 14: a decoder script that lands AFTER the watchdog rejected (or
// after the gate's stall banner) used to be invisible — the gate stayed
// failed and every GLB that had thrown without a decoder stayed a
// stand-in until manual Retry. Landing now notifies subscribers so the
// gate can auto-recover (clear poisoned GLB cache, remount children).
const decoderListeners = new Set<() => void>();
function notifyDecoderLanded() {
  for (const cb of [...decoderListeners]) cb();
}
function loadMeshoptDecoder(): Promise<MeshoptDecoderApi> {
  if (typeof window === "undefined") return Promise.reject(new Error("meshopt decoder needs a window"));
  const have = meshoptOnWindow();
  if (have) return Promise.resolve(have);
  if (!meshoptLoad) {
    meshoptLoad = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = MESHOPT_SRC;
      s.async = true;
      s.crossOrigin = "anonymous";
      // Round 13 decoder watchdog: a stalled script neither loads nor
      // errors, and the pending promise was cached forever, so Retry
      // re-awaited the same hang. Time out, drop the script, and let
      // the catch below clear the cache so Retry truly refetches.
      const watchdog = window.setTimeout(() => {
        // Keep the script element: removing it can cancel the download,
        // and a late landing must still be able to auto-recover the
        // gate (round 14) instead of failing permanently till Retry.
        const stallErr = new Error("meshopt decoder download stalled") as Error & { stalled?: boolean };
        stallErr.stalled = true;
        reject(stallErr);
      }, 15_000);
      s.onload = () => {
        window.clearTimeout(watchdog);
        const d = meshoptOnWindow();
        if (d) {
          resolve(d);
          notifyDecoderLanded();
        } else reject(new Error("MeshoptDecoder missing after meshopt_decoder.js"));
      };
      s.onerror = () => {
        window.clearTimeout(watchdog);
        reject(new Error(`failed to load ${MESHOPT_SRC}`));
      };
      document.head.appendChild(s);
    });
    // A rejected load must not be cached forever: clearing it lets the
    // Retry button actually re-fetch the decoder script.
    meshoptLoad.catch(() => {
      meshoptLoad = null;
    });
  }
  return meshoptLoad;
}

let meshoptWorkers = false;
let meshoptDecoder: MeshoptDecoderApi | null = null;
let ktx2Loader: KTX2Loader | null = null;
let ktx2Detected = false;
let partyQueued = false;

const WARDEN_URL = "/models/warden.glb?v=10";
const PUSHER_URL = "/models/pusher.glb?v=24";
const TRIPPY_V2_URL = "/models/trippy_v2.glb?v=3";
const GUN_URL = "/models/gun.glb?v=1";
const SWORD_URL = "/models/sword.glb?v=4";
/** first-fight enemy model (the imps); gated like the party, see assetGate.ts */
const IMP_URL = "/models/squirrel.glb?v=3";
const ESMERALDA_URL = "/models/esmeralda.glb?v=2";
const WALTER_URL = "/models/walter.glb?v=2";
const PARTY_GLB = [WARDEN_URL, PUSHER_URL, TRIPPY_V2_URL, GUN_URL, SWORD_URL, IMP_URL] as const;
/** critical assets behind the Start/timer gate, one probe each */
const CRITICAL_GLB: { id: CriticalAssetId; url: string; label: string }[] = [
  { id: "warden", url: WARDEN_URL, label: "Warden" },
  { id: "pusher", url: PUSHER_URL, label: "Pusher S" },
  { id: "trippy", url: TRIPPY_V2_URL, label: "Trippy" },
  { id: "gun", url: GUN_URL, label: "gun" },
  { id: "sword", url: SWORD_URL, label: "sword" },
  { id: "imp", url: IMP_URL, label: "Spore Imp" },
];
const ESMERALDA_NEAR = 5.6;

function prepareDecoders(gl?: THREE.WebGLRenderer) {
  if (typeof window === "undefined") return;
  if (!meshoptDecoder) meshoptDecoder = meshoptOnWindow();
  if (meshoptDecoder && !meshoptWorkers) {
    meshoptDecoder.useWorkers(2);
    meshoptWorkers = true;
  }
  if (!ktx2Loader) {
    ktx2Loader = new KTX2Loader();
    ktx2Loader.setWorkerLimit(2);
  }
  if (gl && !ktx2Detected) {
    ktx2Loader.detectSupport(gl);
    ktx2Detected = true;
  }
}

function extendLoaders(loader: unknown) {
  prepareDecoders();
  const gltf = loader as { setMeshoptDecoder: (d: MeshoptDecoderApi) => void; setKTX2Loader: (d: KTX2Loader) => void };
  if (meshoptDecoder) gltf.setMeshoptDecoder(meshoptDecoder);
  if (ktx2Loader) gltf.setKTX2Loader(ktx2Loader);
}

/** Same relative path as before, under models-v2/. Query strings stay. Audio is not rewritten. */
function modelUrl(url: string): string {
  const swapped = url.startsWith("/models/") ? `/models-v2/${url.slice("/models/".length)}` : url;
  return assetUrl(swapped);
}

function useModel(url: string) {
  return useGLTF(modelUrl(url), false, false, extendLoaders);
}
useModel.preload = (url: string) => useGLTF.preload(modelUrl(url), false, false, extendLoaders);

/** Stand-in shown when one GLB fails: the rest of the world keeps rendering. */
function AssetPlaceholder({ position }: { position?: [number, number, number] }) {
  return (
    <mesh position={position ?? [0, 0.7, 0]}>
      <capsuleGeometry args={[0.28, 0.8, 4, 8]} />
      <meshStandardMaterial color="#8a7f6a" roughness={0.9} />
    </mesh>
  );
}

/**
 * Per-asset error boundary. A single failed GLB used to throw through the
 * shared Suspense and blank the whole cast/scatter; now that asset swaps to
 * a placeholder and the failure is reported to the overlay banner. It must
 * NOT ungate Start/timer: only a critical probe reports into the gate, and
 * even then a failure keeps the gate closed until the player explicitly
 * chooses stand-ins (or a Retry loads everything).
 */
class AssetBoundary extends Component<
  {
    label: string;
    fallback?: ReactNode;
    children: ReactNode;
    critical?: { id: CriticalAssetId; generation: number };
  },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.error(`[assets] ${this.props.label} failed to load`, err);
    const st = useGame.getState();
    st.setAssetsError(`(${this.props.label})`);
    if (this.props.critical) st.reportCriticalFailed(this.props.critical.id, this.props.critical.generation);
  }
  render() {
    if (this.state.failed) return this.props.fallback ?? <AssetPlaceholder />;
    return this.props.children;
  }
}

function DecoderGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  // Bumped on auto-recovery so latched AssetBoundaries remount and the
  // GLBs load again now that a decoder exists.
  const [epoch, setEpoch] = useState(0);
  const retry = useGame((st) => st.assetsRetry);
  const degraded = useGame((st) => st.assetsGate.degraded);
  useEffect(() => {
    let live = true;
    let troubled = false; // stall banner or hard failure shown this generation
    let recovered = false;
    const recover = () => {
      if (!live || (recovered && !troubled)) return;
      recovered = true;
      const st = useGame.getState();
      st.reportCriticalLoaded("decoder", retry);
      if (troubled || retry > 0) {
        // Drop cached GLB errors (party, foes, kits, NPCs) so the
        // remounted loaders fetch again with the decoder installed,
        // and clear the stale stall/failure banner. Anything that
        // still fails re-reports itself through its boundary.
        for (const url of [...PARTY_GLB, ESMERALDA_URL, WALTER_URL, ...Object.values(KIT), ...Object.values(FOE_URL)]) {
          useGLTF.clear(modelUrl(url));
        }
        if (st.assetsError?.includes("model decoder") || st.assetsError?.includes("download stalled")) st.setAssetsError(null);
        setEpoch((e) => e + 1);
      }
      troubled = false;
      setFailed(false);
      setReady(true);
    };
    decoderListeners.add(recover);
    // First-load gating (round 12): a stalled decoder script neither
    // loads nor errors, so Start stayed disabled forever with no
    // Retry/stand-ins. Surface it as a failure after 20 s. Round 14:
    // a stall alone no longer renders the children — GLBs thrown
    // without a decoder latched into stand-ins permanently. Children
    // render on ready, on hard failure, or when the player explicitly
    // chooses stand-ins; a late landing auto-recovers via recover().
    const stall = window.setTimeout(() => {
      if (!live) return;
      troubled = true;
      const st = useGame.getState();
      st.setAssetsError("(model decoder stalled)");
      st.reportCriticalFailed("decoder", retry);
    }, 20_000);
    loadMeshoptDecoder().then(
      () => {
        window.clearTimeout(stall);
        recover();
      },
      (err) => {
        window.clearTimeout(stall);
        console.error(err);
        if (!live) return;
        // A decoder that already landed (late script from a previous
        // attempt) beats this rejection: recover instead of failing.
        if (meshoptOnWindow()) {
          recover();
          return;
        }
        // Surface it (overlay banner + Retry / stand-ins). Round 15: a
        // watchdog STALL is not a hard failure — rendering children then
        // threw every GLB without a decoder into latched stand-ins
        // (the exact round-14 bug, via the 15 s watchdog instead of the
        // 20 s gate timer). Stall holds children until the script lands
        // late, Retry succeeds, or stand-ins are chosen; only a real
        // load error renders the fallback world. The gate stays closed
        // either way: a dead decoder must not ungate Start/timer.
        troubled = true;
        if (!(err as { stalled?: boolean } | null)?.stalled) setFailed(true);
        const st = useGame.getState();
        st.setAssetsError("(model decoder)");
        st.reportCriticalFailed("decoder", retry);
      },
    );
    return () => {
      live = false;
      decoderListeners.delete(recover);
      window.clearTimeout(stall);
    };
  }, [retry]);
  if (!ready && !failed && !degraded) return null;
  return <Fragment key={epoch}>{children}</Fragment>;
}

function BootLoaders() {
  const gl = useThree((s) => s.gl);
  prepareDecoders(gl);
  if (!partyQueued && ktx2Detected) {
    partyQueued = true;
    for (const url of PARTY_GLB) useModel.preload(url);
  }
  return null;
}

function WhenPartyReady({ children }: { children: ReactNode }) {
  useModel(WARDEN_URL);
  useModel(PUSHER_URL);
  useModel(TRIPPY_V2_URL);
  useModel(GUN_URL);
  useModel(SWORD_URL);
  return <>{children}</>;
}

function MarkParty() {
  // dev-only readiness stamp; the Start/timer gate is fed by the critical
  // probes below, never by this visual "party settled" marker
  useEffect(() => {
    if (import.meta.env.DEV) window.__partyReady = performance.now();
  }, []);
  return null;
}

/** One critical GLB's gate probe: suspends until it loads, then reports. */
function CriticalProbe({ id, url, generation }: { id: CriticalAssetId; url: string; generation: number }) {
  useModel(url);
  useEffect(() => {
    useGame.getState().reportCriticalLoaded(id, generation);
  }, [id, generation]);
  return null;
}

function CriticalProbes({ generation }: { generation: number }) {
  // First-load gating (round 12): a stalled critical GLB never settles
  // its Suspense probe, so the gate held Start forever with no way to
  // Retry or choose stand-ins. After 30 s, report still-pending
  // criticals as failed (banner offers Retry / stand-ins); a download
  // that lands late still reports loaded and re-opens the gate.
  useEffect(() => {
    const stall = window.setTimeout(() => {
      const st = useGame.getState();
      if (st.assetsRetry !== generation || st.assetsReady) return;
      const pending = CRITICAL_GLB.filter((a) => st.assetsGate.status[a.id] === "pending");
      if (!pending.length) return;
      for (const a of pending) st.reportCriticalFailed(a.id, generation);
      st.setAssetsError("(download stalled)");
    }, 30_000);
    return () => window.clearTimeout(stall);
  }, [generation]);
  return (
    <>
      {CRITICAL_GLB.map((a) => (
        <AssetBoundary key={a.id} label={a.label} fallback={null} critical={{ id: a.id, generation }}>
          <Suspense fallback={null}>
            <CriticalProbe id={a.id} url={a.url} generation={generation} />
          </Suspense>
        </AssetBoundary>
      ))}
    </>
  );
}

export function World() {
  const region = useGame((s) => s.region);
  const assetsRetry = useGame((s) => s.assetsRetry);
  const meta = REGION_META[region];
  return (
    <>
      <color attach="background" args={[meta.sky]} />
      <fog attach="fog" args={[meta.fog, 10, 38]} />
      {/* lower ambient in the open fields so the key light's shadows give contrast */}
      <hemisphereLight intensity={region === "grass" ? 0.42 : 0.62} color={meta.sun} groundColor={meta.ground} />
      <KeyLight region={region} color={meta.sun} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, -8]} receiveShadow>
        <planeGeometry args={[40, 56]} />
        <meshStandardMaterial color={meta.ground} roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, -8]} receiveShadow>
        <planeGeometry args={[2.4, 46]} />
        <meshStandardMaterial color={meta.path} roughness={1} />
      </mesh>
      {region === "pond" && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[POND.x, 0.04, POND.z]}>
          <circleGeometry args={[POND.r, 40]} />
          {/* matte-ish: the old 0.15 roughness / 0.35 metal threw a white glare blob from the camera fill light */}
          <meshStandardMaterial color={"#163f54"} roughness={0.9} metalness={0} />
        </mesh>
      )}
      <DecoderGate key={assetsRetry}>
      <BootLoaders />
      <CriticalProbes generation={assetsRetry} />
      <Suspense fallback={null}>
        <Cast />
        <AssetBoundary label="Walter">
          <WalterDelivered />
        </AssetBoundary>
        <AssetBoundary label="party models" fallback={<MarkParty />}>
          <Suspense fallback={null}>
            <WhenPartyReady>
              <MarkParty />
            </WhenPartyReady>
          </Suspense>
        </AssetBoundary>
      </Suspense>
      <Suspense fallback={null}>
        <AssetBoundary
          label="party models"
          fallback={
            <>
              <Scatter region={region} />
              <Spots />
              {region === "pond" && <PondDressing />}
              {region === "castle" && <CastleShell />}
            </>
          }
        >
          <WhenPartyReady>
            <Scatter region={region} />
            <Spots />
            {region === "pond" && <PondDressing />}
            {region === "castle" && <CastleShell />}
          </WhenPartyReady>
        </AssetBoundary>
      </Suspense>
      <Suspense fallback={null}>
        <AssetBoundary label="party models" fallback={<Foes />}>
          <WhenPartyReady>
            <Foes />
          </WhenPartyReady>
        </AssetBoundary>
      </Suspense>
      </DecoderGate>
      <Driver />
      <PartyLights region={region} />
      <BattleFx />
    </>
  );
}

// Sun key light with real shadows. The shadow frustum is small (14m square)
// and follows the camera's look point, so one 2048 map keeps crisp contact
// shadows wherever the party is. Side-on (+X, slightly ahead) so both the
// chase view and front views get form and a readable ground shadow.
const KEY_DIR = new THREE.Vector3(8, 11, -1.5).normalize();
function KeyLight({ region, color }: { region: RegionId; color: string }) {
  const light = useRef<THREE.DirectionalLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  useFrame(() => {
    const l = light.current;
    if (!l) return;
    // snap to ~shadow-texel steps so moving the frustum doesn't shimmer edges
    const q = 14 / 2048;
    const x = Math.round(look.x / q) * q;
    const z = Math.round(look.z / q) * q;
    target.position.set(x, 0, z);
    target.updateMatrixWorld();
    l.position.set(x + KEY_DIR.x * 18, KEY_DIR.y * 18, z + KEY_DIR.z * 18);
  });
  return (
    <>
      <primitive object={target} />
      <directionalLight
        ref={light}
        target={target}
        castShadow
        intensity={region === "castle" ? 0.6 : region === "grass" ? 1.75 : 1.25}
        color={color}
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.03}
        shadow-camera-left={-7}
        shadow-camera-right={7}
        shadow-camera-top={7}
        shadow-camera-bottom={-7}
        shadow-camera-near={2}
        shadow-camera-far={40}
      />
    </>
  );
}

// Rim + fill that follow the camera so the party reads against dark regions
// (Mistwood especially). Rim sits opposite the camera, fill rides with it.
function PartyLights({ region }: { region: RegionId }) {
  const rim = useRef<THREE.DirectionalLight>(null);
  const fill = useRef<THREE.PointLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  const dir = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera }) => {
    if (!rim.current || !fill.current) return;
    dir.copy(look).sub(camera.position).setY(0);
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
    dir.normalize();
    target.position.copy(look);
    target.updateMatrixWorld();
    rim.current.position.set(look.x + dir.x * 6, look.y + 4, look.z + dir.z * 6);
    fill.current.position.set(camera.position.x, camera.position.y + 0.6, camera.position.z);
  });
  const dark = region === "forest" || region === "castle";
  return (
    <>
      <primitive object={target} />
      <directionalLight ref={rim} target={target} intensity={1.5} color={"#cfe3ff"} />
      <pointLight ref={fill} intensity={dark ? 6 : 3} distance={14} decay={1.6} color={"#ffe6c4"} />
    </>
  );
}

// Game-ready region kits. Textures are 1K and the metalness map is not
// referenced: there is no environment light, so a metal factor near 1 draws
// black. Instances share one prepared geometry (and, for the repeated
// meshes, a decimated index).
const KIT = {
  pineL: "/models/kits/pine-large.glb?v=2",
  pineS: "/models/kits/pine-small.glb?v=2",
  fern: "/models/kits/fern.glb?v=2",
  shroom: "/models/kits/glowshroom.glb?v=2",
  vine: "/models/kits/vinewall.glb?v=2",
  chest: "/models/kits/chest.glb?v=2",
  shrine: "/models/kits/shrine.glb?v=2",
  cave: "/models/kits/cave-arch.glb?v=2",
  bridge: "/models/kits/logbridge.glb?v=2",
  reeds: "/models/kits/reeds.glb?v=2",
  lilies: "/models/kits/lilypads.glb?v=2",
  tuft: "/models/kits/tuft.glb?v=2",
  tall: "/models/kits/tall.glb?v=2",
  flowers: "/models/kits/flowers.glb?v=2",
  rock: "/models/kits/rock.glb?v=2",
  pillar: "/models/kits/pillar.glb?v=2",
  sword: "/models/kits/sword-monument.glb?v=2",
  wall: "/models/kits/wall.glb?v=2",
  tower: "/models/kits/tower.glb?v=2",
  banner: "/models/kits/banner.glb?v=2",
  armor: "/models/kits/armor.glb?v=2",
  lab: "/models/kits/labtable.glb?v=2",
  spikes: "/models/kits/spikes.glb?v=2",
  potions: "/models/kits/potions.glb?v=2",
} as const;

const kitMasters = new Map<string, THREE.Group>();

function kitMaster(url: string, scene: THREE.Group, roughness: number, metalness: number, glow: string | undefined, doubleSide: boolean, decimate: boolean) {
  const key = `${url}|${roughness}|${metalness}|${glow ?? ""}|${doubleSide ? 1 : 0}|${decimate ? 1 : 0}`;
  let master = kitMasters.get(key);
  if (!master) {
    master = scene.clone(true);
    master.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.castShadow = true;
      o.receiveShadow = true;
      const src = Array.isArray(o.material) ? o.material : [o.material];
      const next = src.map((m) => {
        const c = m.clone();
        if ("metalness" in c) {
          const std = c as THREE.MeshStandardMaterial;
          std.metalnessMap = null;
          std.roughnessMap = null;
          std.metalness = metalness;
          std.roughness = roughness;
          std.envMapIntensity = 0.3;
          if (doubleSide) std.side = THREE.DoubleSide;
          if (glow) {
            std.emissive = new THREE.Color(glow);
            std.emissiveMap = std.map;
            std.emissiveIntensity = 0.7;
          }
          std.needsUpdate = true;
        }
        return c;
      });
      o.material = Array.isArray(o.material) ? next : next[0]!;
    });
    if (decimate) decimateHeavy(master);
    kitMasters.set(key, master);
  }
  return master;
}

function KitModel({
  url,
  position,
  rotation,
  scale = 1,
  roughness = 0.84,
  metalness = 0.04,
  glow,
  doubleSide,
  decimate,
}: {
  url: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: number | [number, number, number];
  roughness?: number;
  metalness?: number;
  glow?: string;
  doubleSide?: boolean;
  decimate?: boolean;
}) {
  const gltf = useModel(url);
  const object = useMemo(
    () => kitMaster(url, gltf.scene, roughness, metalness, glow, !!doubleSide, !!decimate).clone(true),
    [url, gltf.scene, roughness, metalness, glow, doubleSide, decimate],
  );
  return (
    <group position={position} rotation={rotation} scale={scale}>
      <primitive object={object} />
    </group>
  );
}

type KitProps = Parameters<typeof KitModel>[0];

/** Each prop GLB loads/fails on its own; one bad file no longer blanks the set. */
function Kit(props: KitProps) {
  return (
    <group position={props.position} rotation={props.rotation} scale={props.scale}>
      <AssetBoundary label={props.url} fallback={<AssetPlaceholder position={[0, 0.4, 0]} />}>
        <Suspense fallback={null}>
          <KitModel {...props} position={undefined} rotation={undefined} scale={undefined} />
        </Suspense>
      </AssetBoundary>
    </group>
  );
}

type Dress = { x: number; z: number; yaw: number; scale: number };

// Keep the path, the party start, every interaction spot and every fight
// clear. Props are visual only — collision stays in the sim.
function dressRoom(region: RegionId, x: number, z: number, pad: number) {
  if (Math.hypot(x, z - 11) < 2.3) return false;
  for (const s of SPOTS[region]) {
    const xReach = s.kind === "vine" ? 3.4 : Math.max(pad, s.kind === "esmeralda" ? 2.1 : 1.55);
    const zReach = s.kind === "vine" ? 1.6 : xReach;
    if (Math.abs(x - s.x) < xReach && Math.abs(z - s.z) < zReach) return false;
  }
  for (const e of ENCOUNTERS[region]) {
    if (Math.hypot(e.x - x, e.z - z) < Math.max(pad, 2.45)) return false;
  }
  if (region === "pond" && Math.hypot(x - POND.x, z - POND.z) < POND.r + 0.2) return false;
  return true;
}

function sprinkle(
  region: RegionId,
  seed: number,
  count: number,
  minAbsX: number,
  pad: number,
  scaleOf: (r: () => number) => number,
  maxX = 7.3,
): Dress[] {
  const rand = rng(seed);
  const out: Dress[] = [];
  const taken: [number, number][] = [];
  for (let n = 0; n < 700 && out.length < count; n++) {
    const x = (rand() - 0.5) * (maxX * 2);
    const z = 12 - rand() * 42;
    if (Math.abs(x) < minAbsX || Math.abs(x) > maxX) continue;
    if (z > 12.2 || z < -30.2) continue;
    if (!dressRoom(region, x, z, pad)) continue;
    if (taken.some(([tx, tz]) => Math.hypot(tx - x, tz - z) < pad * 2)) continue;
    taken.push([x, z]);
    out.push({ x, z, yaw: rand() * Math.PI * 2, scale: scaleOf(rand) });
  }
  return out;
}

function Cull({ points, children }: { points: [number, number][]; children: ReactNode }) {
  const ref = useRef<THREE.Group>(null);
  const tD = useMemo(() => new THREE.Vector3(), []);
  const pts = useRef(points);
  pts.current = points;
  useFrame(({ camera }) => {
    const g = ref.current;
    if (!g) return;
    const st = useGame.getState();
    const fighting = st.fighters.length > 0 && st.phase !== "explore" && st.phase !== "talk" && st.phase !== "title";
    tD.set(look.x - camera.position.x, 0, look.z - camera.position.z);
    const subject = tD.length();
    if (subject > 0.5) tD.multiplyScalar(1 / subject);
    g.children.forEach((m, i) => {
      const sp = pts.current[i];
      if (!sp) return;
      let hide = fighting && Math.abs(sp[0] - sim.arenaX) < 5.5 && sp[1] > sim.arenaZ - 3.6 && sp[1] < sim.arenaZ + 10;
      if (!fighting && subject > 0.5) {
        const vx = sp[0] - camera.position.x;
        const vz = sp[1] - camera.position.z;
        const depth = vx * tD.x + vz * tD.z;
        const lat = Math.abs(vx * tD.z - vz * tD.x);
        hide = depth > -0.6 && depth < subject - 0.7 && lat < depth * 1.1 + 1.2;
      }
      m.visible = !hide;
    });
  });
  return <group ref={ref}>{children}</group>;
}

// Bank ring, the shallow ford, a log bridge laid along that ford, reeds and
// lily pads. The ford collision is unchanged — the bridge is the crossing
// you already walk.
function PondDressing() {
  const reeds = useMemo(() => {
    const rand = rng(77);
    const out: Dress[] = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + 0.2;
      const x = Math.cos(a) * (POND.r + 0.05);
      const z = POND.z + Math.sin(a) * (POND.r + 0.05);
      if (Math.abs(x) < 1.75) continue;
      if (!dressRoom("pond", x, z, 1.2)) continue;
      out.push({ x, z, yaw: rand() * Math.PI * 2, scale: 1.05 + rand() * 0.4 });
    }
    return out;
  }, []);
  const lilies = useMemo(() => {
    const rand = rng(91);
    const out: Dress[] = [];
    for (let n = 0; n < 500 && out.length < 7; n++) {
      const a = rand() * Math.PI * 2;
      const rad = 1.9 + rand() * (POND.r - 2.8);
      const x = Math.cos(a) * rad;
      const z = POND.z + Math.sin(a) * rad;
      if (Math.abs(x) < 1.4) continue;
      if (out.some((o) => Math.hypot(o.x - x, o.z - z) < 1.55)) continue;
      out.push({ x, z, yaw: rand() * Math.PI * 2, scale: 1.15 + rand() * 0.5 });
    }
    return out;
  }, []);
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[POND.x, 0.025, POND.z]}>
        <ringGeometry args={[POND.r + 0.15, POND.r + 1.15, 48]} />
        <meshStandardMaterial color={REGION_META.pond.path} roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[POND.x, 0.05, POND.z]}>
        <planeGeometry args={[POND.fordHalf * 2, POND.r * 2 - 0.3]} />
        <meshStandardMaterial color={"#5f8c93"} roughness={0.9} />
      </mesh>
      {/* local +X is the log's length; yaw 90 lays each log along the ford.
          Sunk so the top sits just above the water and the party isn't impaled. */}
      {[-4.6, -2.3, 0, 2.3, 4.6].map((z) => (
        <Kit
          key={z}
          url={KIT.bridge}
          position={[POND.x, 0, POND.z + z]}
          rotation={[0, Math.PI / 2, 0]}
          scale={[2.45, 1.45, 2.05]}
          roughness={0.78}
          metalness={0.02}
        />
      ))}
      {reeds.map((p, i) => (
        <Kit key={`r${i}`} url={KIT.reeds} position={[p.x, 0, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.9} metalness={0.02} doubleSide />
      ))}
      {lilies.map((p, i) => (
        <Kit key={`l${i}`} url={KIT.lilies} position={[p.x, 0.055, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.72} metalness={0.02} doubleSide />
      ))}
      <WillowArch z={-29.2} />
    </group>
  );
}

// Two bent willow trunks leaning into a shared canopy, with drooping
// strands (the straight posts + crossbar read as a gallows).
function WillowArch({ z }: { z: number }) {
  const parts = useMemo(() => {
    const trunk = (side: number) =>
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(side * 1.9, 0, 0),
          new THREE.Vector3(side * 1.75, 1.1, 0.05),
          new THREE.Vector3(side * 1.35, 2.2, 0),
          new THREE.Vector3(side * 0.6, 2.85, -0.05),
          new THREE.Vector3(0, 3.0, 0),
        ]),
        16,
        0.15,
        7,
      );
    const strands: { x: number; zz: number; len: number; bend: number }[] = [];
    const r = rng(7);
    for (let i = 0; i < 26; i++) {
      const x = -2.1 + (i / 25) * 4.2 + (r() - 0.5) * 0.15;
      // canopy height along the arch; strands hang from it
      const top = 3.0 - Math.pow(Math.abs(x) / 2.1, 2) * 1.0;
      // keep the walkway clear: short strands over the path
      const len = Math.abs(x) < 1.1 ? 0.45 + r() * 0.35 : 1.1 + r() * 0.9;
      strands.push({ x, zz: (r() - 0.5) * 0.7, len: Math.min(len, top - 0.4), bend: (r() - 0.5) * 0.25 });
    }
    const strandGeo = new THREE.CylinderGeometry(0.035, 0.012, 1, 4);
    strandGeo.translate(0, -0.5, 0);
    return { left: trunk(-1), right: trunk(1), strands, strandGeo, r };
  }, []);
  return (
    <group position={[0, 0, z]}>
      <mesh geometry={parts.left}>
        <meshStandardMaterial color={"#4d3b2a"} roughness={1} />
      </mesh>
      <mesh geometry={parts.right}>
        <meshStandardMaterial color={"#4d3b2a"} roughness={1} />
      </mesh>
      {/* leaf canopy */}
      {[-1.5, -0.75, 0, 0.75, 1.5].map((x, i) => (
        <mesh key={x} position={[x, 3.05 - Math.abs(x) * 0.28, (i % 2) * 0.12 - 0.06]} scale={[0.75, 0.32, 0.55]}>
          <sphereGeometry args={[1, 8, 6]} />
          <meshStandardMaterial color={i % 2 ? "#5f8a4a" : "#6e9a52"} roughness={1} flatShading />
        </mesh>
      ))}
      {parts.strands.map((s, i) => {
        const top = 3.0 - Math.pow(Math.abs(s.x) / 2.1, 2) * 1.0;
        return (
          <mesh key={i} geometry={parts.strandGeo} position={[s.x, top, s.zz]} rotation={[s.bend, 0, s.bend * 0.6]} scale={[1, s.len, 1]}>
            <meshStandardMaterial color={i % 3 ? "#7aa65a" : "#8fbf68"} roughness={1} />
          </mesh>
        );
      })}
    </group>
  );
}

function CastleShell() {
  const wallZ = useMemo(() => {
    const zs: number[] = [];
    for (let z = 12; z >= -30.2; z -= 4.55) zs.push(Math.round(z * 100) / 100);
    return zs;
  }, []);
  const banners: [number, number, number][] = [
    [-2.25, 6.5, Math.PI / 2],
    [2.25, 6.5, -Math.PI / 2],
    [-2.25, -6.2, Math.PI / 2],
    [2.25, -14.5, -Math.PI / 2],
  ];
  return (
    <group>
      <Cull points={wallZ.flatMap((z) => [[-3.68, z] as [number, number], [3.68, z]])}>
        {wallZ.flatMap((z) =>
          ([-3.68, 3.68] as const).map((x) => (
            <Kit
              key={`${x}:${z}`}
              url={KIT.wall}
              position={[x, 0, z]}
              rotation={[0, Math.PI / 2, 0]}
              scale={[5, 3.7, 1.35]}
              roughness={0.9}
              metalness={0.03}
              decimate
            />
          )),
        )}
      </Cull>
      <Kit url={KIT.tower} position={[6.15, 0, 2.4]} scale={5.4} roughness={0.88} metalness={0.03} />
      {banners.map(([x, z, yaw], i) => (
        <Kit key={i} url={KIT.banner} position={[x, 0, z]} rotation={[0, yaw, 0]} scale={2.25} roughness={0.88} metalness={0.02} doubleSide />
      ))}
      {/* a second suit, visual only — the interactable one stays on its spot */}
      <Kit url={KIT.armor} position={[2.55, 0, -20]} rotation={[0, -Math.PI / 2, 0]} scale={1.62} roughness={0.48} metalness={0.22} />
    </group>
  );
}

function Scatter({ region }: { region: RegionId }) {
  const pines = useMemo(() => (region === "forest" ? sprinkle("forest", 401, 8, 3.35, 2.15, (r) => 4.15 + r() * 0.7) : []), [region]);
  const saplings = useMemo(() => (region === "forest" ? sprinkle("forest", 418, 7, 2.45, 1.65, (r) => 2.45 + r() * 0.55) : []), [region]);
  const ferns = useMemo(() => (region === "forest" ? sprinkle("forest", 433, 12, 1.7, 0.85, (r) => 1.35 + r() * 0.5) : []), [region]);
  const shrooms = useMemo(() => (region === "forest" ? sprinkle("forest", 447, 4, 2.05, 1.15, (r) => 0.62 + r() * 0.22) : []), [region]);
  const tufts = useMemo(() => (region === "grass" ? sprinkle("grass", 510, 14, 1.55, 0.9, (r) => 0.75 + r() * 0.45) : []), [region]);
  const tall = useMemo(() => (region === "grass" ? sprinkle("grass", 524, 7, 1.85, 1.15, (r) => 1.05 + r() * 0.3) : []), [region]);
  const flowers = useMemo(() => (region === "grass" ? sprinkle("grass", 538, 7, 1.6, 0.95, (r) => 1.15 + r() * 0.4) : []), [region]);
  const rocks = useMemo(() => (region === "grass" ? sprinkle("grass", 552, 5, 2.4, 1.35, (r) => 0.75 + r() * 0.55) : []), [region]);
  const treePts = useMemo(() => [...pines, ...saplings].map((p) => [p.x, p.z] as [number, number]), [pines, saplings]);
  if (region === "castle" || region === "pond") return null;
  return (
    <group>
      {region === "forest" && (
        <>
          <Cull points={treePts}>
            {pines.map((p, i) => (
              <Kit key={`pl${i}`} url={KIT.pineL} position={[p.x, 0, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.9} metalness={0.02} doubleSide decimate />
            ))}
            {saplings.map((p, i) => (
              <Kit key={`ps${i}`} url={KIT.pineS} position={[p.x, 0, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.9} metalness={0.02} doubleSide decimate />
            ))}
          </Cull>
          {ferns.map((p, i) => (
            <Kit key={`f${i}`} url={KIT.fern} position={[p.x, 0, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.92} metalness={0.02} doubleSide />
          ))}
          {shrooms.map((p, i) => (
            <Kit key={`g${i}`} url={KIT.shroom} position={[p.x, 0, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.7} metalness={0.02} glow={"#b6ff6a"} doubleSide />
          ))}
        </>
      )}
      {region === "grass" && (
        <>
          <Cull points={rocks.map((p) => [p.x, p.z] as [number, number])}>
            {rocks.map((p, i) => (
              <Kit key={`k${i}`} url={KIT.rock} position={[p.x, 0, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.92} metalness={0.02} decimate />
            ))}
          </Cull>
          {tufts.map((p, i) => (
            <Kit key={`t${i}`} url={KIT.tuft} position={[p.x, 0, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.92} metalness={0.02} doubleSide />
          ))}
          {tall.map((p, i) => (
            <Kit key={`h${i}`} url={KIT.tall} position={[p.x, 0, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.9} metalness={0.02} doubleSide />
          ))}
          {flowers.map((p, i) => (
            <Kit key={`w${i}`} url={KIT.flowers} position={[p.x, 0, p.z]} rotation={[0, p.yaw, 0]} scale={p.scale} roughness={0.86} metalness={0.02} doubleSide />
          ))}
        </>
      )}
    </group>
  );
}

function WalterModel() {
  const gltf = useModel(WALTER_URL);
  const model = useMemo(() => {
    const clone = cloneSkeleton(gltf.scene) as THREE.Group;
    clone.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false;
      fixBlendMaterials(o);
      singlePass(o);
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || !("metalness" in m)) continue;
        m.metalness = 0;
        m.roughness = Math.max((m as THREE.MeshStandardMaterial).roughness ?? 0.7, 0.72);
      }
    });
    return clone;
  }, [gltf.scene]);
  return <primitive object={model} />;
}

// The rigged file stands short of the party. Scale him up so a father
// reads taller than Warden.
const WALTER_SCALE = 2.2;

function WalterWhenNear() {
  const [stage, setStage] = useState(0);
  useFrame(() => {
    if (stage >= 2) return;
    const spot = SPOTS.forest.find((s) => s.id === "walter");
    if (!spot) return;
    const d = Math.hypot(sim.x - spot.x, sim.z - spot.z);
    if (stage === 0 && d < 16) {
      useModel.preload(WALTER_URL);
      setStage(1);
    } else if (stage >= 1 && d < 14) setStage(2);
  });
  if (stage < 2) return null;
  return (
    <AssetBoundary label="Walter">
      <Suspense fallback={null}>
        <WalterModel />
      </Suspense>
    </AssetBoundary>
  );
}

function WalterDelivered() {
  const phase = useGame((s) => s.phase);
  if (phase !== "success") return null;
  return (
    <group position={[-3.05, 0, 0.45]} rotation={[0, 0.55, 0]} scale={WALTER_SCALE}>
      <Suspense fallback={null}>
        <WalterModel />
      </Suspense>
    </group>
  );
}

function EsmeraldaModel() {
  const gltf = useModel(ESMERALDA_URL);
  const model = useMemo(() => {
    const clone = gltf.scene.clone(true);
    clone.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.castShadow = true;
      o.receiveShadow = true;
      fixBlendMaterials(o);
      singlePass(o);
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || !("metalness" in m)) continue;
        m.metalness = 0;
        m.roughness = Math.max(m.roughness ?? 0.6, 0.72);
      }
    });
    return clone;
  }, [gltf.scene]);
  return <primitive object={model} />;
}

// She is off the trailhead. Preload a step before she should appear, and
// keep the stump up if her file is still coming in.
function EsmeraldaWhenNear() {
  const [stage, setStage] = useState(0);
  useFrame(() => {
    if (stage >= 2) return;
    const spot = SPOTS.forest.find((s) => s.id === "esmeralda");
    if (!spot) return;
    const d = Math.hypot(sim.x - spot.x, sim.z - spot.z);
    if (stage === 0 && d < ESMERALDA_NEAR + 1.2) {
      useModel.preload(ESMERALDA_URL);
      setStage(1);
    } else if (stage >= 1 && d < ESMERALDA_NEAR) setStage(2);
  });
  if (stage < 2) return null;
  return (
    <AssetBoundary label="Esmeralda">
      <Suspense fallback={null}>
        <EsmeraldaModel />
      </Suspense>
    </AssetBoundary>
  );
}

function Spots() {
  const region = useGame((s) => s.region);
  const burned = useGame((s) => s.flags.burned);
  const vines = useGame((s) => s.flags.vines);
  // the cut vine wall is gone (it stayed up, labelled, after cutting)
  const spots = SPOTS[region].filter((s) => (s.id !== "hilt" || burned) && !(s.kind === "vine" && vines));
  return (
    <group>
      {spots.map((s) => (
        <group key={s.id} position={[s.x, 0, s.z]}>
          <Prop kind={s.kind} />
        </group>
      ))}
    </group>
  );
}

function Prop({ kind }: { kind: string }) {
  if (kind === "fungus") {
    return <Kit url={KIT.shroom} scale={0.95} roughness={0.62} metalness={0.02} glow={"#c6ff70"} doubleSide />;
  }
  if (kind === "vine") {
    // three segments across the trail; the whole group unmounts once cut
    return (
      <group>
        {([-1.2, 0, 1.2] as const).map((x) => (
          <Kit key={x} url={KIT.vine} position={[x, 0, 0]} scale={[3.05, 2.4, 2.2]} roughness={0.9} metalness={0.02} doubleSide decimate />
        ))}
      </group>
    );
  }
  if (kind === "chest") {
    return <Kit url={KIT.chest} scale={0.95} roughness={0.78} metalness={0.06} />;
  }
  if (kind === "fishing") {
    return (
      <mesh position={[0, 0.15, 0]}>
        <sphereGeometry args={[0.22, 10, 8]} />
        <meshStandardMaterial color={"#d7e7f2"} emissive={"#7ec8e8"} emissiveIntensity={0.5} />
      </mesh>
    );
  }
  if (kind === "shrine") {
    return <Kit url={KIT.shrine} scale={1.65} roughness={0.86} metalness={0.03} />;
  }
  if (kind === "pillar") {
    const cols: [number, number, number, number][] = [
      [0, 0, 0.2, 2.55],
      [1.15, 0.45, 0.5, 2.05],
      [-0.9, 0.7, -0.3, 2.35],
    ];
    return (
      <group>
        {cols.map(([x, z, yaw, scale], i) => (
          <Kit key={i} url={KIT.pillar} position={[x, 0, z]} rotation={[0, yaw, 0]} scale={scale} roughness={0.9} metalness={0.02} />
        ))}
      </group>
    );
  }
  if (kind === "cave") {
    // arch mouth is the model's +Z face; yaw -90 turns that toward the path
    return <Kit url={KIT.cave} rotation={[0, -Math.PI / 2, 0]} scale={2.35} roughness={0.9} metalness={0.03} decimate />;
  }
  if (kind === "bark") {
    return (
      <mesh position={[0, 0.8, 0]}>
        <cylinderGeometry args={[0.18, 0.24, 1.6, 6]} />
        <meshStandardMaterial color={"#5c4632"} />
      </mesh>
    );
  }
  if (kind === "grass") {
    return <Kit url={KIT.tall} scale={1.55} roughness={0.9} metalness={0.02} doubleSide />;
  }
  if (kind === "hilt") {
    return <Kit url={KIT.sword} rotation={[0, -0.5, 0]} scale={3.05} roughness={0.55} metalness={0.16} />;
  }
  if (kind === "spikes") {
    return <Kit url={KIT.spikes} scale={1.55} roughness={0.55} metalness={0.18} />;
  }
  if (kind === "vial") {
    return <Kit url={KIT.potions} scale={0.72} roughness={0.38} metalness={0.06} />;
  }
  if (kind === "lab") {
    // table sits off the centre line so the hall stays walkable; the spot is unchanged
    return <Kit url={KIT.lab} position={[1.55, 0, 0.15]} rotation={[0, -0.6, 0]} scale={1.4} roughness={0.72} metalness={0.05} />;
  }
  if (kind === "armor") {
    return <Kit url={KIT.armor} rotation={[0, Math.PI / 2, 0]} scale={1.62} roughness={0.48} metalness={0.22} />;
  }
  if (kind === "walter") {
    return (
      <group rotation={[0, 2.05, 0]} scale={WALTER_SCALE}>
        <WalterWhenNear />
      </group>
    );
  }
  if (kind === "esmeralda") {
    return (
      <group>
        {/* she faces +Z in the file; turn her toward the path and the party */}
        <group rotation={[0, -0.9, 0]}>
          <EsmeraldaWhenNear />
        </group>
        <group position={[-0.55, 0, 0.35]}>
          <mesh position={[0, 0.18, 0]} castShadow>
            <cylinderGeometry args={[0.28, 0.32, 0.36, 7]} />
            <meshStandardMaterial color={"#5c4632"} roughness={1} />
          </mesh>
          <mesh position={[0, 0.37, 0]} rotation={[-Math.PI / 2, 0, 0.4]}>
            <circleGeometry args={[0.34, 10]} />
            <meshStandardMaterial color={"#6e2433"} roughness={0.85} />
          </mesh>
          {[
            [-0.08, 0.05],
            [0.07, -0.02],
            [0.0, 0.1],
          ].map(([x, z], i) => (
            <mesh key={i} position={[x, 0.42, z]} castShadow>
              <cylinderGeometry args={[0.07, 0.07, 0.035, 10]} />
              <meshStandardMaterial color={i === 1 ? "#c4a574" : "#e6d2a8"} roughness={0.7} />
            </mesh>
          ))}
          <mesh position={[0.12, 0.44, 0.08]} rotation={[0.4, 0.6, 0.2]} castShadow>
            <boxGeometry args={[0.1, 0.05, 0.06]} />
            <meshStandardMaterial color={"#2f6b45"} roughness={0.6} />
          </mesh>
          <mesh position={[-0.12, 0.44, -0.06]} rotation={[0.2, -0.4, 0.5]} castShadow>
            <boxGeometry args={[0.09, 0.045, 0.055]} />
            <meshStandardMaterial color={"#d4a017"} roughness={0.45} metalness={0.15} />
          </mesh>
        </group>
      </group>
    );
  }
  return null;
}

function Foes() {
  const region = useGame((s) => s.region);
  const defeated = useGame((s) => s.defeated);
  const phase = useGame((s) => s.phase);
  const lab = useGame((s) => s.flags.lab);
  if (phase !== "explore" && phase !== "talk" && phase !== "pause" && phase !== "fieldqte") return null;
  return (
    <group>
      {ENCOUNTERS[region].map((enc) => {
        if (defeated.includes(enc.id)) return null;
        if (enc.id === "c-lord" && !lab) return null;
        return (
          <FoeGroup key={enc.id} id={enc.id} x={enc.x} z={enc.z}>
            {enc.foes.map((f, i) => (
              <Figure key={enc.id + i} kind={f.kind} position={[(i - (enc.foes.length - 1) / 2) * 0.8, 0, 0]} rotation={0} />
            ))}
          </FoeGroup>
        );
      })}
    </group>
  );
}

// Encounter group that walks toward the party once it is spotted (GDD:
// "Combat starts on contact. Enemies are visible."). Gate guardians hold.
function FoeGroup({ id, x, z, children }: { id: string; x: number; z: number; children: React.ReactNode }) {
  const g = useRef<THREE.Group>(null);
  useFrame(() => {
    const o = sim.foeOff[id];
    if (!g.current) return;
    g.current.position.set(x + (o?.x ?? 0), 0, z + (o?.z ?? 0));
    if (o && (o.x || o.z)) g.current.rotation.y = Math.atan2(sim.x - g.current.position.x, sim.z - g.current.position.z);
  });
  return (
    <group ref={g} position={[x, 0, z]}>
      {children}
    </group>
  );
}

const AGGRO_R = 6;
const LEASH_R = 9;
function stepAggro(region: RegionId, defeated: string[], dt: number) {
  const safe = performance.now() < sim.safeUntil;
  for (const enc of ENCOUNTERS[region]) {
    if (GUARDS.has(enc.id) || enc.id === "c-lord" || defeated.includes(enc.id)) continue;
    const o = (sim.foeOff[enc.id] ??= { x: 0, z: 0 });
    const fx = enc.x + o.x;
    const fz = enc.z + o.z;
    const dParty = Math.hypot(sim.x - fx, sim.z - fz);
    const chase = !safe && dParty < AGGRO_R && Math.hypot(sim.x - enc.x, sim.z - enc.z) < LEASH_R;
    const tx = chase ? sim.x : enc.x;
    const tz = chase ? sim.z : enc.z;
    const dx = tx - fx;
    const dz = tz - fz;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) continue;
    const step = Math.min(d, (chase ? 2.6 : 1.2) * dt);
    const nx = fx + (dx / d) * step;
    const nz = fz + (dz / d) * step;
    if (inDeepWater(region, nx, nz, 0)) continue;
    o.x = nx - enc.x;
    o.z = nz - enc.z;
  }
}

const tmpV = new THREE.Vector3();
const portraitAspect = (c: THREE.PerspectiveCamera) => c.aspect < 1;

// Battle party slots (x, z offsets from arena centre). Wider spacing plus a
// slight stagger so nobody stands behind Trippy from the battle camera.
const PARTY_SLOTS: [number, number][] = [SLOT_BY_ID.warden, SLOT_BY_ID.pusher, SLOT_BY_ID.trippy];
// Battle camera direction (unit-ish), 3/4 view from the party side.
const BATTLE_DIR = new THREE.Vector3(0.42, 0.52, 0.74).normalize();

// Party head positions (world), written by Cast after it places the group and
// read by the camera so the lens never sits inside a body. A dithered fade
// used to hide that intersection and turned Pusher's hair into a see-through shell.
const partyHead = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const PARTY_HEAD_R = [0.42, 1.05, 0.7];
const PARTY_BODY_DROP = [0.7, 0.65, 0.58];
const PARTY_BODY_R = [0.48, 0.55, 0.98];

function shoveOut(pos: THREE.Vector3, x: number, y: number, z: number, r: number) {
  const dx = pos.x - x;
  const dy = pos.y - y;
  const dz = pos.z - z;
  const d2 = dx * dx + dy * dy + dz * dz;
  if (d2 >= r * r) return;
  if (d2 < 1e-8) {
    pos.y += r;
    return;
  }
  const d = Math.sqrt(d2);
  const k = (r - d) / d;
  pos.x += dx * k;
  pos.y += dy * k;
  pos.z += dz * k;
}

function keepCameraOut(pos: THREE.Vector3) {
  for (let n = 0; n < 4; n++) {
    for (let i = 0; i < 3; i++) {
      const h = partyHead[i];
      if (h.y < -5) continue;
      shoveOut(pos, h.x, h.y, h.z, PARTY_HEAD_R[i]);
      shoveOut(pos, h.x, h.y - PARTY_BODY_DROP[i], h.z, PARTY_BODY_R[i]);
    }
  }
  if (pos.y < 0.35) pos.y = 0.35;
}

// The old proximity / sight-line fade dithered whoever the orbit camera
// passed near. On Pusher that hashed her hair into a see-through shell and,
// from above, dropped her whole body to ~40% opacity. The camera now slides
// around the party instead, so materials stay solid. One restore pass clears
// a fade left on by a hot reload.
const fadeDebug: Record<string, number> = {};
function fadeNearCamera(g: THREE.Group | null, id: string) {
  if (!g) return;
  fadeDebug[id] = 1;
  if (!g.visible) g.visible = true;
  if (g.userData.fade === 1 || g.userData.fade === undefined) {
    g.userData.fade = 1;
    return;
  }
  g.userData.fade = 1;
  g.traverse((m) => {
    if (!(m instanceof THREE.Mesh)) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      if (mat.userData.baseOpacity === undefined) continue;
      mat.opacity = mat.userData.baseOpacity;
      mat.transparent = mat.userData.baseTransparent;
      mat.alphaHash = false;
      mat.depthWrite = true;
      mat.needsUpdate = true;
    }
  });
}

// Material.clone() drops onBeforeCompile / customProgramCacheKey (shader
// patches: boot soles, the feathered scalp cap, Trippy's cuffs). Carry them
// over so a faded actor keeps its patched shaders.
function cloneMaterial<M extends THREE.Material>(x: M): M {
  const c = x.clone() as M;
  if (Object.prototype.hasOwnProperty.call(x, "onBeforeCompile")) c.onBeforeCompile = x.onBeforeCompile;
  if (Object.prototype.hasOwnProperty.call(x, "customProgramCacheKey")) c.customProgramCacheKey = x.customProgramCacheKey;
  return c;
}

function Cast() {
  const w = useRef<THREE.Group>(null);
  const p = useRef<THREE.Group>(null);
  const t = useRef<THREE.Group>(null);
  const size = useThree((s) => s.size);
  useFrame(({ camera }) => {
    // anchors for damage numbers: party groups + arena foe slots
    const st = useGame.getState();
    const put = (id: string, x: number, y: number, z: number, dx = 0) => {
      tmpV.set(x, y, z).project(camera);
      anchors[id] = { x: ((tmpV.x + 1) / 2) * 100 + dx, y: ((1 - tmpV.y) / 2) * 100 };
    };
    if (st.fighters.length) {
      const foes = st.fighters.filter((f) => f.side === "enemy" && f.vigor > 0);
      // while Pusher cuts she stands right in front of the foe and covers its
      // head from the camera (and the head sits at the top edge of the frame, so
      // there is no room above it): drop that foe's damage numbers to its body
      // and move them to the right of it, clear of her hair
      const cut = sim.act.pusher;
      const cutting = !!cut?.target && (comboIndex(cut.clip) >= 0 || cut.tag === "in");
      foes.forEach((f, i) => {
        const fx = sim.arenaX + (i - (foes.length - 1) / 2) * 1.2;
        const own = cutting && Math.hypot(cut!.target![0] - fx, cut!.target![2] - (sim.arenaZ - 2.2)) < 0.6;
        put(f.id, fx, 0.3 + 1.25 * (FOE_SCALE[f.kind] ?? 1.1) + (own ? FLOAT_DROP : 0), sim.arenaZ - 2.2, own ? FLOAT_SIDE : 0);
      });
      ["warden", "pusher", "trippy"].forEach((id, i) => put(id, sim.arenaX + PARTY_SLOTS[i][0], 2.2, sim.arenaZ + PARTY_SLOTS[i][1]));
    }
    void size;
    afterCast.current = () => {
      fadeNearCamera(w.current, "warden");
      fadeNearCamera(p.current, "pusher");
      fadeNearCamera(t.current, "trippy");
    };
  });
  const afterCast = useRef<() => void>(() => {});
  const noteHeads = () => {
    const refs = [w.current, p.current, t.current];
    const y = [1.58, 1.55, 1.35];
    for (let i = 0; i < 3; i++) {
      const g = refs[i];
      if (!g || !g.visible) partyHead[i].set(0, -99, 0);
      else partyHead[i].set(g.position.x, g.position.y + y[i], g.position.z);
    }
  };
  useFrame(() => {
    const s = useGame.getState();
    const fighting = s.fighters.length > 0 && (s.phase === "choose" || s.phase === "enemy" || s.phase === "qte" || s.phase === "pause");
    if (s.phase === "title" || s.phase === "success" || s.phase === "gameover") {
      setGroup(w.current, -1.6, 0, 0.4, 0);
      setGroup(p.current, 0, 0, 0, 0);
      setGroup(t.current, 1.7, 0, 0.3, 0);
      noteHeads();
      return;
    }
    if (fighting) {
      const party = ["warden", "pusher", "trippy"] as const;
      const refs = [w, p, t];
      party.forEach((id, i) => {
        const f = s.fighters.find((x) => x.id === id);
        const ref = refs[i].current;
        if (!ref) return;
        ref.visible = Boolean(f && f.vigor > 0);
        const px = sim.arenaX + PARTY_SLOTS[i][0];
        const pz = sim.arenaZ + PARTY_SLOTS[i][1];
        // turn to face the target while an attack act is running
        const act = sim.act[id];
        let yaw = Math.PI;
        if (act?.target && sim.clock * 1000 < act.until) yaw = Math.atan2(act.target[0] - px, act.target[2] - pz);
        const cur = (ref.userData.yaw as number | undefined) ?? Math.PI;
        const dy = Math.atan2(Math.sin(yaw - cur), Math.cos(yaw - cur));
        ref.userData.yaw = cur + dy * 0.25;
        setGroup(ref, px, f && f.vigor > 0 ? 0 : -3, pz, ref.userData.yaw);
      });
      noteHeads();
      return;
    }
    const face = sim.yaw + Math.PI;
    const fx = -Math.sin(sim.yaw);
    const fz = -Math.cos(sim.yaw);
    const rx = Math.cos(sim.yaw);
    const rz = -Math.sin(sim.yaw);
    const down = (id: "warden" | "pusher" | "trippy") => (s.party[id].vigor <= 0 ? -2 : 0);
    setGroup(w.current, sim.x, down("warden"), sim.z, face);
    setGroup(p.current, sim.x - fx * 1.2 + rx * 0.7, down("pusher"), sim.z - fz * 1.2 + rz * 0.7, face);
    setGroup(t.current, sim.x - fx * 1.55 - rx * 0.65, down("trippy"), sim.z - fz * 1.55 - rz * 0.65, face);
    noteHeads();
  });
  // registered after the positioning frame, so it sees this frame's positions
  useFrame(() => afterCast.current());
  return (
    <group>
      <group ref={w}>
        <Figure kind="warden" />
      </group>
      <group ref={p}>
        <Figure kind="pusher" />
      </group>
      <group ref={t}>
        <Figure kind="trippy" />
      </group>
      <ArenaFoes />
    </group>
  );
}

// A foe that just went down stays on the field for DEATH_S (sim clock) and plays a down reaction in
// animateFoe; transforms only, no model edit. The imp stands right behind Pusher S while she cuts, so
// the reaction is a sideways knock-back: over DEATH_FLY_S the body is thrown ~DEATH_SLIDE m to the side,
// clear of her silhouette from the battle camera, while it tips onto its side. It then lies there for
// the rest of DEATH_HOLD_S (counted from the killing blow) and only then shrinks/fades away.
const DEATH_FLY_S = 0.35;
const DEATH_HOLD_S = 1.2;
const DEATH_S = 1.5;
const dying: Record<string, { at: number }> = {};
const DEATH_SLIDE = 1.7; // m sideways, screen-right (away from Pusher S)
const DEATH_TIP = 1.5; // rad, ~86deg onto its side

function ArenaFoes() {
  const fighters = useGame((s) => s.fighters);
  const phase = useGame((s) => s.phase);
  const alive = useRef(new Set<string>());
  const [, bump] = useState(0);
  const enemies = fighters.filter((f) => f.side === "enemy");
  if (!fighters.length) {
    alive.current.clear();
    for (const k of Object.keys(dying)) delete dying[k];
  }
  for (const f of enemies) {
    if (f.vigor > 0) alive.current.add(f.id);
    else if (alive.current.delete(f.id)) dying[f.id] = { at: sim.clock };
  }
  useFrame(() => {
    let changed = false;
    for (const k of Object.keys(dying)) {
      if (sim.clock - dying[k].at > DEATH_S) {
        delete dying[k];
        changed = true;
      }
    }
    if (changed) bump((n) => n + 1);
  });
  if (!fighters.length || (phase !== "choose" && phase !== "enemy" && phase !== "qte" && phase !== "pause")) return null;
  const foes = enemies.filter((f) => f.vigor > 0 || dying[f.id]);
  return (
    <group position={[sim.arenaX, 0, sim.arenaZ - 2.2]}>
      {foes.map((f, i) => (
        <Figure key={f.id} fid={f.id} kind={f.kind} position={[(i - (foes.length - 1) / 2) * 1.2, 0, 0]} rotation={0} />
      ))}
    </group>
  );
}

function setGroup(g: THREE.Group | null, x: number, y: number, z: number, yaw: number) {
  if (!g) return;
  g.position.set(x, y, z);
  g.rotation.set(0, yaw, 0);
  g.visible = y > -1;
}

function Figure({ kind, position, rotation, fid }: { kind: string; position?: [number, number, number]; rotation?: number; fid?: string }) {
  const tint = ENEMY_META[kind]?.tint;
  return (
    <group position={position} rotation={rotation !== undefined ? [0, rotation, 0] : undefined}>
      <AssetBoundary label={kind}>
        <Suspense fallback={null}>
          {kind === "warden" && <Warden />}
          {kind === "pusher" && <Pusher />}
          {kind === "trippy" && <Trippy />}
          {kind !== "warden" && kind !== "pusher" && kind !== "trippy" && <Foe kind={kind} tint={tint ?? "#666"} fid={fid} />}
        </Suspense>
      </AssetBoundary>
    </group>
  );
}

let bootTex: THREE.CanvasTexture | null = null;
// Trippy's boots shipped as flat near-black boxes that read as grey plastic.
// Paint them in the ant's lacquer style: black upper, red sole band, stitch line.
function trippyBootMaterial(geo: THREE.BufferGeometry) {
  if (!bootTex) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    const grad = g.createLinearGradient(0, 0, 0, 64);
    grad.addColorStop(0, "#1b0d10");
    grad.addColorStop(0.62, "#0d0708");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    g.fillStyle = "#b3141d";
    g.fillRect(0, 48, 64, 16);
    g.fillStyle = "#e8424b";
    g.fillRect(0, 48, 64, 2);
    g.strokeStyle = "#7a1f6b";
    g.setLineDash([3, 3]);
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(0, 40);
    g.lineTo(64, 40);
    g.stroke();
    bootTex = new THREE.CanvasTexture(c);
    bootTex.colorSpace = THREE.SRGBColorSpace;
  }
  // The boot boxes' UVs don't place the painted sole band, so colour the sole
  // in the shader from the mesh's own local height instead.
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const soleTop = bb.min.y + (bb.max.y - bb.min.y) * 0.3;
  const m = new THREE.MeshStandardMaterial({ name: "Boot", map: bootTex, roughness: 0.38, metalness: 0.1, emissive: new THREE.Color("#2a0306"), emissiveIntensity: 0.6 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.soleTop = { value: soleTop };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vLocalY;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLocalY = position.y;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vLocalY;\nuniform float soleTop;")
      .replace(
        "#include <map_fragment>",
        "#include <map_fragment>\nfloat sole = 1.0 - smoothstep(soleTop - 0.004, soleTop + 0.004, vLocalY);\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.05, 0.07), sole);",
      );
  };
  m.customProgramCacheKey = () => "trippy-boot-sole";
  return m;
}

// Some foe GLBs (bunny warrior = wind spirit/knight, squirrel) have feet but
// no legs: the feet float 15-20cm under the body. Bridge the gap with a short
// leg in the foot's material.
const legGeo = new THREE.CylinderGeometry(1, 1, 1, 8);
function addMissingLegs(root: THREE.Object3D) {
  let hasLegs = false;
  const feet: THREE.Mesh[] = [];
  const bodies: THREE.Mesh[] = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    if (/^Leg/i.test(o.name)) hasLegs = true;
    else if (/^Foot[LR]$/.test(o.name)) feet.push(o);
    else bodies.push(o);
  });
  if (hasLegs || feet.length === 0) return;
  const fb = new THREE.Box3();
  const bb = new THREE.Box3();
  for (const foot of feet) {
    fb.setFromObject(foot);
    const cx = (fb.min.x + fb.max.x) / 2;
    const cz = (fb.min.z + fb.max.z) / 2;
    // lowest torso mesh that sits over this foot
    let bottom = Infinity;
    for (const b of bodies) {
      bb.setFromObject(b);
      if (bb.min.y <= fb.max.y + 0.01 || bb.min.y > 0.6) continue;
      if (cx < bb.min.x - 0.02 || cx > bb.max.x + 0.02) continue;
      bottom = Math.min(bottom, bb.min.y);
    }
    const gap = bottom - fb.max.y;
    if (!Number.isFinite(bottom) || gap < 0.06) continue;
    const r = Math.max(0.025, Math.min(0.05, (fb.max.x - fb.min.x) * 0.3));
    const leg = new THREE.Mesh(legGeo, foot.material);
    leg.name = "Leg" + foot.name.slice(4);
    const h = gap + 0.06; // overlap foot and torso by 3cm each
    leg.scale.set(r, h, r);
    leg.position.set(cx, fb.max.y - 0.03 + h / 2, cz);
    root.add(leg);
  }
}

// Perf: three draws transparent double-sided materials twice (back faces,
// then front). Pusher's 228k-tri hair alone cost 456k tris a frame; one pass
// looks the same at this size.
function singlePass(o: THREE.Mesh) {
  for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
    if (m && m.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true;
  }
}

// GLB exports flag Pusher's skin and hair cards alphaMode BLEND. GLTFLoader
// turns that into transparent + depthWrite:false, so the scalp and the 228k
// hair cards never write depth and get sorted per object, not per card: from
// behind/above the (fully opaque!) scalp drew over the hair -> "bald spot",
// and back cards blended over front ones -> see-through hair. Fix: opaque
// textures become opaque materials; hair cards become alpha-tested cutouts
// (depth-writing, alpha-to-coverage for soft MSAA edges, both sides).
const alphaFixed = new WeakSet<THREE.Material>();
function mapAlphaMin(tex: THREE.Texture | null) {
  const img = tex?.image as CanvasImageSource | undefined;
  if (!img || typeof document === "undefined") return 0;
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return 0;
    ctx.drawImage(img, 0, 0, 64, 64);
    const px = ctx.getImageData(0, 0, 64, 64).data;
    let min = 255;
    for (let i = 3; i < px.length; i += 4) min = Math.min(min, px[i]);
    return min;
  } catch {
    return 0;
  }
}
function fixBlendMaterials(o: THREE.Mesh) {
  for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
    if (!m || alphaFixed.has(m) || !m.transparent) continue;
    const map = (m as THREE.MeshStandardMaterial).map ?? null;
    const hair = /hair/i.test(m.name) || /hair/i.test(map?.name ?? "");
    if (!hair && m.opacity < 1) continue;
    alphaFixed.add(m);
    if (hair) {
      m.transparent = false;
      m.opacity = 1;
      m.alphaTest = 0.45;
      m.alphaToCoverage = true;
      m.depthWrite = true;
      m.side = THREE.DoubleSide;
      m.forceSinglePass = false;
      // Overlapping curl cards z-fight when the camera is close. A small
      // offset lets the outer cards win without punching extra holes.
      m.polygonOffset = true;
      m.polygonOffsetFactor = -1;
      m.polygonOffsetUnits = -2;
    } else if (mapAlphaMin(map) >= 250) {
      m.transparent = false;
      m.depthWrite = true;
    } else continue;
    m.needsUpdate = true;
  }
}

// Pusher's groom is curly cards with mostly-transparent roots, so even with
// solid cards the light skin-textured scalp shows through at the crown and
// parting. Give the hair a dark scalp underlay: the head triangles that sit in
// the hair-root zone (dense card vertices within ~1cm) get a second skinned
// draw in hair colour, polygon-offset so it wins the depth test over skin.
const scalpGeoCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry | null>();
let scalpMat: THREE.MeshStandardMaterial | null = null;
function scalpGeometry(head: THREE.SkinnedMesh, hair: THREE.SkinnedMesh) {
  const hg = head.geometry as THREE.BufferGeometry;
  if (scalpGeoCache.has(hg)) return scalpGeoCache.get(hg)!;
  let out: THREE.BufferGeometry | null = null;
  const hp = hair.geometry.attributes.position;
  const pos = hg.attributes.position;
  if (hg.index && hp && pos) {
    // hair verts -> head-local space, hashed into 6mm voxels
    head.updateWorldMatrix(true, false);
    hair.updateWorldMatrix(true, false);
    const toHead = head.matrixWorld.clone().invert().multiply(hair.matrixWorld);
    const vs = 0.006;
    const grid = new Map<string, number>();
    const v = new THREE.Vector3();
    for (let i = 0; i < hp.count; i++) {
      v.fromBufferAttribute(hp, i).applyMatrix4(toHead);
      const k = `${Math.floor(v.x / vs)},${Math.floor(v.y / vs)},${Math.floor(v.z / vs)}`;
      grid.set(k, (grid.get(k) ?? 0) + 1);
    }
    const dense = (i: number) => {
      v.fromBufferAttribute(pos, i);
      const bx = Math.floor(v.x / vs);
      const by = Math.floor(v.y / vs);
      const bz = Math.floor(v.z / vs);
      let n = 0;
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) n += grid.get(`${bx + dx},${by + dy},${bz + dz}`) ?? 0;
      // dense roots, plus the crown above the forehead line, where the curls
      // part and leave a thin whorl
      return n >= 20 || (v.y > 1.6 && v.z < 0.12);
    };
    const n = pos.count;
    const core = new Uint8Array(n);
    for (let i = 0; i < n; i++) core[i] = dense(i) ? 1 : 0;
    // Feathered hairline: the dense-root region alone ends in a hard,
    // triangle-stepped line across the forehead. Measure each vertex's
    // distance along the mesh to that boundary (inside: negative), then fade
    // the cap from opaque ~6mm inside the boundary to clear 8-20mm outside it,
    // with the reach varied by a smooth positional noise so the line is
    // irregular (baby hairs) and follows the root contour along the brow.
    const idx = hg.index;
    const adj: number[][] = Array.from({ length: n }, () => []);
    for (let t = 0; t < idx.count; t += 3) {
      const a = idx.getX(t);
      const b = idx.getX(t + 1);
      const c = idx.getX(t + 2);
      adj[a].push(b, c);
      adj[b].push(a, c);
      adj[c].push(a, b);
    }
    const pa = new THREE.Vector3();
    const pb = new THREE.Vector3();
    const geodesic = (seed: (i: number) => boolean, limit: number) => {
      const d = new Float32Array(n).fill(Infinity);
      const heap: [number, number][] = [];
      const push = (e: [number, number]) => {
        heap.push(e);
        let k = heap.length - 1;
        while (k > 0) {
          const pk = (k - 1) >> 1;
          if (heap[pk][0] <= heap[k][0]) break;
          [heap[pk], heap[k]] = [heap[k], heap[pk]];
          k = pk;
        }
      };
      const pop = () => {
        const top = heap[0];
        const last = heap.pop()!;
        if (heap.length) {
          heap[0] = last;
          let k = 0;
          for (;;) {
            const l = 2 * k + 1;
            const r = l + 1;
            let m = k;
            if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
            if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
            if (m === k) break;
            [heap[m], heap[k]] = [heap[k], heap[m]];
            k = m;
          }
        }
        return top;
      };
      for (let i = 0; i < n; i++) {
        if (seed(i)) {
          d[i] = 0;
          push([0, i]);
        }
      }
      while (heap.length) {
        const [di, i] = pop();
        if (di > d[i] || di > limit) continue;
        pa.fromBufferAttribute(pos, i);
        for (const j of adj[i]) {
          const nd = di + pa.distanceTo(pb.fromBufferAttribute(pos, j));
          if (nd < d[j]) {
            d[j] = nd;
            push([nd, j]);
          }
        }
      }
      return d;
    };
    const dOut = geodesic((i) => core[i] === 1, 0.02);
    const dIn = geodesic((i) => core[i] === 0, 0.01);
    const alpha = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(pos, i);
      const noise = 0.5 + 0.25 * Math.sin(v.x * 210 + v.y * 37) + 0.25 * Math.sin(v.x * 95 - v.z * 160 + v.y * 70);
      const reach = 0.008 + 0.012 * noise;
      const sd = core[i] ? -Math.min(dIn[i], 0.01) : dOut[i];
      const u = THREE.MathUtils.clamp((sd + 0.006) / (reach + 0.006), 0, 1);
      alpha[i] = 1 - u * u * (3 - 2 * u);
    }
    const keep: number[] = [];
    for (let t = 0; t < idx.count; t += 3) {
      const a = idx.getX(t);
      const b = idx.getX(t + 1);
      const c = idx.getX(t + 2);
      if (alpha[a] > 0.01 || alpha[b] > 0.01 || alpha[c] > 0.01) keep.push(a, b, c);
    }
    if (keep.length) {
      out = new THREE.BufferGeometry();
      for (const name of ["position", "normal", "skinIndex", "skinWeight"]) {
        const at = hg.getAttribute(name);
        if (at) out.setAttribute(name, at);
      }
      out.setAttribute("capAlpha", new THREE.BufferAttribute(alpha, 1));
      out.setIndex(keep);
      out.boundingSphere = hg.boundingSphere;
    }
  }
  scalpGeoCache.set(hg, out);
  return out;
}
// Hair-coloured underlay, faded by the per-vertex capAlpha (feathered
// hairline). Blended without depth writes: the alpha-tested hair cards in
// front of it still win the depth test, and it never hides the skin's depth.
function scalpCapMaterial() {
  const m = new THREE.MeshStandardMaterial({
    color: "#120c09",
    roughness: 0.95,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float capAlpha;\nvarying float vCapA;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCapA = capAlpha;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vCapA;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.a *= vCapA;");
  };
  m.customProgramCacheKey = () => "scalp-cap-feather";
  return m;
}

// Pusher's eyeballs (material "Eyes") poke 1-4mm through the upper lid and
// outer corners: a Blender ray-cast over the eye region found the eyeball in
// front of lid skin on 92 rays (2.9% of the visible eye), which renders as a
// bright sclera rim. Seat them 3mm deeper (bind space, once per shared
// geometry, ~3.2mm in world): ~21 of the 92 rays remain (4mm would leave
// ~10), visible eye area -2.5%, no new holes.
const seatedEyes = new WeakSet<THREE.BufferGeometry>();
function seatEyes(o: THREE.Mesh) {
  const m = o.material;
  if (Array.isArray(m) || m?.name !== "Eyes") return;
  const g = o.geometry as THREE.BufferGeometry;
  if (seatedEyes.has(g)) return;
  seatedEyes.add(g);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, pos.getZ(i) - 0.003);
  pos.needsUpdate = true;
  g.computeBoundingSphere();
}
// A few of Pusher's curl cards lie flat on the forehead (on or up to 2mm
// inside the skin): they render like squiggles drawn on the skin. Blender
// check: 7.7k hair verts (1.3%) within +-2.5mm of the front-facing skin above
// the eyes. Lift those along the skin normal to 2.5mm off the skin (the
// groom is triangle soup, so moving single vertices tears nothing). Once per
// shared geometry, in bind space.
const liftedHair = new WeakSet<THREE.BufferGeometry>();
function liftForeheadCurls(hair: THREE.SkinnedMesh, head: THREE.SkinnedMesh, eyes: THREE.Mesh | null) {
  const hg = hair.geometry as THREE.BufferGeometry;
  const sp = head.geometry.attributes.position;
  const sn = head.geometry.attributes.normal;
  const hp = hg.attributes.position;
  if (liftedHair.has(hg) || !sp || !sn || !hp) return;
  liftedHair.add(hg);
  head.updateWorldMatrix(true, false);
  hair.updateWorldMatrix(true, false);
  const toHead = head.matrixWorld.clone().invert().multiply(hair.matrixWorld);
  const toHair = toHead.clone().invert();
  // forehead = front-facing skin above the eyes
  let eyeTop = -Infinity;
  if (eyes) {
    eyes.updateWorldMatrix(true, false);
    const toH = head.matrixWorld.clone().invert().multiply(eyes.matrixWorld);
    const ep = eyes.geometry.attributes.position;
    const e = new THREE.Vector3();
    for (let i = 0; i < ep.count; i++) eyeTop = Math.max(eyeTop, e.fromBufferAttribute(ep, i).applyMatrix4(toH).y);
  }
  if (!Number.isFinite(eyeTop)) return;
  head.geometry.computeBoundingBox();
  const centre = head.geometry.boundingBox!.getCenter(new THREE.Vector3());
  const LIFT = 0.0025;
  // skin triangles above the eyes, bucketed by the 1cm cells their (padded) bbox covers
  const idx = head.geometry.index;
  const cs = 0.01;
  const cells = new Map<string, number[]>();
  const tris: THREE.Triangle[] = [];
  const nrm: THREE.Vector3[] = [];
  const triCount = idx ? idx.count / 3 : sp.count / 3;
  const vi = (k: number) => (idx ? idx.getX(k) : k);
  for (let t = 0; t < triCount; t++) {
    const ia = vi(3 * t);
    const ib = vi(3 * t + 1);
    const ic = vi(3 * t + 2);
    const tri = new THREE.Triangle(
      new THREE.Vector3().fromBufferAttribute(sp, ia),
      new THREE.Vector3().fromBufferAttribute(sp, ib),
      new THREE.Vector3().fromBufferAttribute(sp, ic),
    );
    if (Math.max(tri.a.y, tri.b.y, tri.c.y) < eyeTop - 0.005) continue;
    // outward face normal (agrees with the authored vertex normals)
    const fn = tri.getNormal(new THREE.Vector3());
    const vn = new THREE.Vector3().fromBufferAttribute(sn, ia).add(new THREE.Vector3().fromBufferAttribute(sn, ib)).add(new THREE.Vector3().fromBufferAttribute(sn, ic));
    if (fn.dot(vn) < 0) fn.negate();
    if (fn.z < 0.45) continue; // front-facing forehead only
    const id = tris.length;
    tris.push(tri);
    nrm.push(fn);
    const bb = new THREE.Box3().setFromPoints([tri.a, tri.b, tri.c]).expandByScalar(0.004);
    for (let x = Math.floor(bb.min.x / cs); x <= Math.floor(bb.max.x / cs); x++)
      for (let y = Math.floor(bb.min.y / cs); y <= Math.floor(bb.max.y / cs); y++)
        for (let z = Math.floor(bb.min.z / cs); z <= Math.floor(bb.max.z / cs); z++) {
          const k = `${x},${y},${z}`;
          const c = cells.get(k);
          if (c) c.push(id);
          else cells.set(k, [id]);
        }
  }
  const v = new THREE.Vector3();
  const cp = new THREE.Vector3();
  const best = new THREE.Vector3();
  let moved = 0;
  for (let i = 0; i < hp.count; i++) {
    v.fromBufferAttribute(hp, i).applyMatrix4(toHead);
    if (v.y < eyeTop || v.z < centre.z) continue;
    const list = cells.get(`${Math.floor(v.x / cs)},${Math.floor(v.y / cs)},${Math.floor(v.z / cs)}`);
    if (!list) continue;
    let bd = Infinity;
    let bi = -1;
    for (const t of list) {
      tris[t].closestPointToPoint(v, cp);
      const d = cp.distanceToSquared(v);
      if (d < bd) {
        bd = d;
        bi = t;
        best.copy(cp);
      }
    }
    if (bi < 0 || bd > 0.004 * 0.004) continue;
    const d = v.clone().sub(best).dot(nrm[bi]);
    if (d <= -0.002 || d >= LIFT) continue;
    v.addScaledVector(nrm[bi], LIFT - d).applyMatrix4(toHair);
    hp.setXYZ(i, v.x, v.y, v.z);
    moved++;
  }
  if (moved) {
    hp.needsUpdate = true;
    hg.computeBoundingSphere();
  }
  hairLiftLog.push(moved);
}
const hairLiftLog: number[] = [];

function addScalpCap(root: THREE.Object3D) {
  let hair: THREE.SkinnedMesh | null = null;
  const skins: THREE.SkinnedMesh[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.SkinnedMesh) || Array.isArray(o.material)) return;
    if (/hair/i.test(o.material.name)) hair = o;
    else if (/^skin$/i.test(o.material.name)) skins.push(o);
  });
  if (!hair) return;
  const hairMesh: THREE.SkinnedMesh = hair;
  let eyes: THREE.Mesh | null = null;
  root.traverse((o) => {
    if (o instanceof THREE.Mesh && !Array.isArray(o.material) && o.material.name === "Eyes") eyes = o;
  });
  // the head is the skin mesh that reaches highest (Pusher's hands are skin too)
  const top = (m: THREE.Mesh) => (m.geometry.computeBoundingBox(), m.geometry.boundingBox!.max.y);
  const headSkin = skins.reduce<THREE.SkinnedMesh | null>((a, b) => (!a || top(b) > top(a) ? b : a), null);
  if (headSkin) liftForeheadCurls(hairMesh, headSkin, eyes);
  for (const head of skins) {
    const geo = scalpGeometry(head, hair);
    if (!geo || !head.parent) continue;
    scalpMat ??= scalpCapMaterial();
    const cap = new THREE.SkinnedMesh(geo, scalpMat);
    cap.name = "ScalpCap";
    cap.frustumCulled = false;
    cap.castShadow = false;
    cap.receiveShadow = true;
    cap.position.copy(head.position);
    cap.quaternion.copy(head.quaternion);
    cap.scale.copy(head.scale);
    head.parent.add(cap);
    cap.bind(head.skeleton, head.bindMatrix);
  }
}

// Perf: the hero GLBs carry film-grade meshes (Pusher's hair 228k tris,
// Warden's wrist watch 85k). Decimate anything over 20k tris to ~25% once,
// on the shared cached geometry, so every clone benefits. Index-only, so
// skinning attributes are untouched.
const decimated = new WeakSet<THREE.BufferGeometry>();
const decimateLog: { name: string; from: number; to: number }[] = [];
function decimateHeavy(root: THREE.Object3D) {
  const jobs: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry as THREE.BufferGeometry;
    if (o.name === "PusherBody" || o.name === "WardenBody" || g.getAttribute("skinIndex") || decimated.has(g) || !g.index) return;
    const pos = g.attributes.position;
    if (!(pos instanceof THREE.BufferAttribute) || pos.itemSize !== 3 || !(pos.array instanceof Float32Array)) return;
    if (g.index.count / 3 < 20000) return;
    decimated.add(g);
    jobs.push(o);
  });
  if (!jobs.length || !MeshoptSimplifier.supported) return;
  void MeshoptSimplifier.ready.then(() => {
    for (const o of jobs) {
      const g = o.geometry as THREE.BufferGeometry;
      const src = g.index!;
      const idx = src.array instanceof Uint32Array ? src.array : Uint32Array.from(src.array as ArrayLike<number>);
      const target = Math.max(6000 * 3, Math.floor((idx.length * 0.25) / 3) * 3);
      const [out] = MeshoptSimplifier.simplify(idx, g.attributes.position.array as Float32Array, 3, target, 0.01);
      if (out.length >= idx.length * 0.9) continue;
      g.setIndex(new THREE.BufferAttribute(out, 1));
      // three needs drawRange/groups to cover the new, shorter index
      g.clearGroups();
      g.setDrawRange(0, Infinity);
      decimateLog.push({ name: o.name, from: idx.length / 3, to: out.length / 3 });
    }
  });
}

// Bunny-warrior (wind spirit, knight) ear tips are flat-topped black
// cylinders that read as cut off. Swap in a lathed, rounded tip wide enough
// to cap the ear, in a softer dark brown.
let earTipGeo: THREE.LatheGeometry | null = null;
let earTipMat: THREE.MeshStandardMaterial | null = null;
function roundEarTips(root: THREE.Object3D) {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || !/^EarTip[LR]$/.test(o.name)) return;
    if (!earTipGeo) {
      const pts: THREE.Vector2[] = [];
      // ear is a frustum narrowing to r 0.045 at its top (tip-local y -0.10)
      for (let i = 0; i <= 14; i++) {
        const t = i / 14;
        const y = -0.15 + t * 0.32;
        const r = 0.05 * Math.sqrt(Math.max(0, 1 - Math.pow(t, 2.4))) * (1 + 0.12 * Math.sin(t * Math.PI));
        pts.push(new THREE.Vector2(r, y));
      }
      earTipGeo = new THREE.LatheGeometry(pts, 12);
      earTipMat = new THREE.MeshStandardMaterial({ color: "#3b2a18", roughness: 0.6 });
    }
    o.geometry = earTipGeo;
    o.material = earTipMat!;
  });
}

function Rig({ url, scale = 1 }: { url: string; scale?: number }) {
  const gltf = useModel(url);
  const model = useMemo(() => {
    const clone = gltf.scene.clone(true);
    clone.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        if (!Array.isArray(o.material) && o.material?.name === "Boot") o.material = trippyBootMaterial(o.geometry);
        fixBlendMaterials(o);
        singlePass(o);
      }
    });
    addMissingLegs(clone);
    roundEarTips(clone);
    return clone;
  }, [gltf.scene]);
  return <primitive object={model} scale={scale} />;
}

const clipNow: Record<string, string> = {};

const LOOP_CLIPS = new Set(["Idle", "Walk", "Run", "Aim", "Guard", "Charge", "Victory"]);

function pickClip(who: "warden" | "pusher") {
  const now = sim.clock * 1000;
  const act = sim.act[who];
  if (act && now < act.until) {
    if (act.tag === "out") {
      // pivot on Idle feet for the first and last COMBO_TURN_MS of the run back, run in between
      const u = (now - act.start) / 1000;
      const len = (act.until - act.start) / 1000;
      if (u < TURN_S || u > len - TURN_S) return "Idle";
    }
    return act.clip;
  }
  const s = useGame.getState();
  if (s.phase !== "title" && s.party[who].vigor <= 0) return "Down";
  if (s.phase === "success") return "Victory";
  if (s.phase === "gameover") return "Down";
  if (s.phase === "explore") {
    const speed = Math.abs(sim.speed);
    if (speed > 5) return "Run";
    if (speed > 0.35) return "Walk";
  }
  if (s.phase === "choose" || s.phase === "qte") {
    const me = s.fighters.find((f) => f.id === s.queue[0]);
    if (me?.kind === who) return who === "warden" ? "Aim" : "Guard";
  }
  return "Idle";
}

// Hand-bone offsets. Gun: barrel +Z, grip -Y. Sword: blade and grip +Y.
// Basis puts the barrel / blade along the fist (hand local +X is the curl
// tunnel for the sword; gun barrel follows hand +Y, grip along hand X).
const WEAPON_CFG = {
  warden: { url: GUN_URL, pos: [0.055, 0.085, 0.02] as V3, rot: [0, 0, 0] as V3, scale: 1 },
  pusher: { url: SWORD_URL, pos: [-0.05, 0.08, 0.015] as V3, rot: [0, 0, 0] as V3, scale: 0.7 },
};
type V3 = [number, number, number];
const BASE_Q = {
  warden: new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)),
  ),
  pusher: new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1)),
  ),
};
// upper-arm abduction that keeps Pusher's sleeves/hands clear of the coat
const ARM_SPREAD = THREE.MathUtils.degToRad(11);
// shoulder-to-target distance at which Pusher's cut passes through the foe
const SWORD_REACH = 1.0;
const gripQuat = (x: number, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
// Right-hand fist. +X closes the four fingers toward the palm; the thumb crosses the grip.
const RIGHT_GRIP: [string, THREE.Quaternion][] = [
  ["RightHandIndex1", gripQuat(1.15)],
  ["RightHandIndex2", gripQuat(1.3)],
  ["RightHandIndex3", gripQuat(0.8)],
  ["RightHandMiddle1", gripQuat(1.22)],
  ["RightHandMiddle2", gripQuat(1.4)],
  ["RightHandMiddle3", gripQuat(0.9)],
  ["RightHandRing1", gripQuat(1.25)],
  ["RightHandRing2", gripQuat(1.4)],
  ["RightHandRing3", gripQuat(0.9)],
  ["RightHandPinky1", gripQuat(1.12)],
  ["RightHandPinky2", gripQuat(1.25)],
  ["RightHandPinky3", gripQuat(0.75)],
  ["RightHandThumb1", gripQuat(0.45, 0.85, -0.65)],
  ["RightHandThumb2", gripQuat(0.5)],
  ["RightHandThumb3", gripQuat(0.4)],
];
const wv = new THREE.Vector3();
const wv2 = new THREE.Vector3();


// Ground distance one Walk/Run cycle covers, measured from the stance: how
// fast the planted toe sweeps back under the hips (root space, clip time)
// while it is within 1.5cm of its lowest point, times the clip length.
// (The foot's total fore/aft range overestimates nothing but these clips
// sweep the stance faster than the average, so 2*(max-min) left the planted
// foot sliding backwards.) Used to time the clip to the move speed.
function strideOf(clip: THREE.AnimationClip, root: THREE.Object3D) {
  const toes = ["LeftToeBase", "RightToeBase"].map((n) => root.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o);
  if (!toes.length) return 0;
  const saved: [THREE.Object3D, THREE.Vector3, THREE.Quaternion, THREE.Vector3][] = [];
  root.traverse((o) => saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]));
  const mixer = new THREE.AnimationMixer(root);
  mixer.clipAction(clip).play();
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const N = 96;
  const dt = clip.duration / N;
  const samples = toes.map(() => [] as THREE.Vector3[]);
  const p = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    mixer.setTime(dt * i);
    root.updateMatrixWorld(true);
    toes.forEach((t, k) => samples[k].push(t.getWorldPosition(p).applyMatrix4(inv).clone()));
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
  for (const [o, pos, q, sc] of saved) {
    o.position.copy(pos);
    o.quaternion.copy(q);
    o.scale.copy(sc);
  }
  const speeds: number[] = [];
  for (const s of samples) {
    const lo = Math.min(...s.map((v) => v.y));
    for (let i = 0; i < N; i++) {
      const a = s[(i + N - 1) % N];
      const b = s[(i + 1) % N];
      if (s[i].y < lo + 0.015 && a.y < lo + 0.03 && b.y < lo + 0.03) speeds.push(Math.abs(b.z - a.z) / (2 * dt));
    }
  }
  if (!speeds.length) return 0;
  speeds.sort((x, y) => x - y);
  return speeds[Math.floor(speeds.length / 2)] * clip.duration;
}

const smooth01 = (x: number) => {
  const v = Math.max(0, Math.min(1, x));
  return v * v * (3 - 2 * v);
};

const UP = new THREE.Vector3(0, 1, 0);
const IDENTITY_Q = new THREE.Quaternion();
const AX_X = new THREE.Vector3(1, 0, 0);
const AX_Y = new THREE.Vector3(0, 1, 0);
const AX_Z = new THREE.Vector3(0, 0, 1);
function setWorldQuat(b: THREE.Object3D, world: THREE.Quaternion, w = 1) {
  const pq = b.parent ? b.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  const local = pq.invert().multiply(world);
  if (w >= 0.999) b.quaternion.copy(local);
  else b.quaternion.slerp(local, Math.max(0, w));
  b.updateMatrixWorld(true);
}
function rotateWorld(b: THREE.Object3D, q: THREE.Quaternion) {
  setWorldQuat(b, q.clone().multiply(b.getWorldQuaternion(new THREE.Quaternion())));
}
// Point bone-local +X at xWorld and +Y at yWorld (y is flattened against x).
function setHandAxes(bone: THREE.Object3D, xWorld: THREE.Vector3, yWorld: THREE.Vector3) {
  const x = xWorld.clone().normalize();
  const y = yWorld.clone().addScaledVector(x, -x.dot(yWorld));
  if (y.lengthSq() < 1e-8) return;
  y.normalize();
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  setWorldQuat(bone, new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)));
}
// Point bone-local +Y at yWorld and +Z at zWorld (z is flattened against y).
function setAxesYThenZ(bone: THREE.Object3D, yWorld: THREE.Vector3, zWorld: THREE.Vector3) {
  const y = yWorld.clone().normalize();
  const z = zWorld.clone().addScaledVector(y, -y.dot(zWorld));
  if (z.lengthSq() < 1e-8) return;
  z.normalize();
  const x = new THREE.Vector3().crossVectors(y, z).normalize();
  setWorldQuat(bone, new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)));
}
// Carry pose. Upper-arm +X is the elbow hinge (character right), so the
// forearm only bends forward. Gun: wrist straight, palm to the ribs, barrel
// along the forearm. Sword: arm hangs the way the alley walk does — soft
// elbow, blade dangling down and out — and `pend` (left foot forward = +1)
// lets that arm swing with the step.
function hangRightArm(upper: THREE.Object3D, fore: THREE.Object3D, hand: THREE.Object3D, fwd: THREE.Vector3, right: THREE.Vector3, kind: "gun" | "sword", pend = 0) {
  const gun = kind === "gun";
  const upperDir = new THREE.Vector3(0, -1, 0)
    .addScaledVector(fwd, gun ? 0.2 : 0.04 + pend * 0.28)
    .addScaledVector(right, gun ? 0.14 : 0.16)
    .normalize();
  setHandAxes(upper, right, upperDir);
  fore.quaternion.setFromAxisAngle(AX_X, gun ? 0.52 : 0.22 + Math.max(0, pend) * 0.12);
  fore.updateMatrixWorld(true);
  const foreDir = AX_Y.clone().applyQuaternion(fore.getWorldQuaternion(new THREE.Quaternion()));
  if (gun) {
    setAxesYThenZ(hand, foreDir, right.clone().negate());
    return;
  }
  // Opens outward, tip a little forward of the thigh so the edge faces the ground
  // and the point stays off the coat.
  const bladeDir = new THREE.Vector3(0, -0.88, 0).addScaledVector(right, 0.26).addScaledVector(fwd, 0.34).normalize();
  setHandAxes(hand, bladeDir, UP);
}
/** Cubic (Catmull-Rom) through [t, v] keys; holds the end values outside. */
function keyTrack(keys: number[][], t: number, comp = 1): number {
  if (t <= keys[0][0]) return keys[0][comp];
  const n = keys.length - 1;
  if (t >= keys[n][0]) return keys[n][comp];
  let i = 0;
  while (t > keys[i + 1][0]) i++;
  const k0 = keys[Math.max(0, i - 1)];
  const k1 = keys[i];
  const k2 = keys[i + 1];
  const k3 = keys[Math.min(n, i + 2)];
  const h = k2[0] - k1[0];
  const u = (t - k1[0]) / h;
  // finite-difference tangents scaled to this segment
  const m1 = ((k2[comp] - k0[comp]) / (k2[0] - k0[0] || h)) * h;
  const m2 = ((k3[comp] - k1[comp]) / (k3[0] - k1[0] || h)) * h;
  const u2 = u * u;
  const u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * k1[comp] + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * k2[comp] + (u3 - u2) * m2;
}
function dirTrack(keys: number[][], t: number) {
  return [keyTrack(keys, t, 1), keyTrack(keys, t, 2), keyTrack(keys, t, 3)];
}
// Pusher's slash, lead-channel times (s): wind-up 0.14, mid-cut 0.215,
// contact 0.27, follow-through 0.40, recovery 0.56, back to idle by ~0.84.
// Each link lags the one before; the blade (last link) crosses the target
// at 0.27 + 0.07 = 0.34, where the hit is scheduled (0.33).
const SWING_LAG = { hips: 0, spine: 0.02, arm: 0.04, fore: 0.055, hand: 0.07 };
// pelvis yaw / chest twist / forward lean (deg); the 0.70 key is the settle
const SWING_HIPS = [[0, 0], [0.14, 15], [0.215, 4], [0.27, -8], [0.4, -16], [0.56, -5], [0.7, 2], [0.84, 0]];
const SWING_SPINE = [[0, 0], [0.14, 22], [0.215, 8], [0.27, -6], [0.4, -18], [0.56, -4], [0.7, 2], [0.84, 0]];
const SWING_LEAN = [[0, 0], [0.14, -9], [0.215, 0], [0.27, 12], [0.4, 15], [0.56, 4], [0.7, -1.5], [0.84, 0]];
// directions in the chest frame: [t, right, up, forward]
const SWING_UPPER = [[0.14, 0.85, 0.35, -0.2], [0.215, 0.8, 0.3, 0.5], [0.27, 0.45, 0.0, 0.9], [0.4, -0.2, -0.6, 0.75], [0.56, 0.3, -0.85, 0.4]];
const SWING_FORE = [[0.14, -0.25, 0.85, -0.45], [0.215, 0.55, 0.6, 0.55], [0.27, 0.1, -0.35, 0.93], [0.4, -0.7, -0.55, 0.45], [0.56, 0.05, -0.25, 0.97]];
const SWING_BLADE = [[0.14, 0.25, 0.35, -0.9], [0.215, 0.8, 0.55, 0.25], [0.27, -0.35, -0.45, 0.82], [0.4, -0.75, -0.6, -0.25], [0.56, 0.0, 0.55, 0.83]];
/** 0..1 blend of the keyed swing over the clip pose (ease in, hold, ease out). */
function swingEnvelope(t: number) {
  if (t < 0) return 0;
  if (t < 0.14) return smooth01(t / 0.14);
  if (t < 0.56) return 1;
  return 1 - smooth01((t - 0.56) / 0.28);
}
/** Ground offset (m, toward the target) of Pusher's slash footwork. */
function slashStep(t: number, reach: number) {
  const back = t < 0.14 ? smooth01(t / 0.14) : 1 - smooth01((t - 0.14) / 0.14);
  const fwdK = t < 0.5 ? smooth01((t - 0.12) / 0.18) : 1 - smooth01((t - 0.5) / 0.3);
  return reach * fwdK - 0.09 * back;
}

const TURN_S = COMBO_TURN_MS / 1000;
/** Pusher's Slash1-5 string: index of a combo clip, or -1 */
const comboIndex = (clip?: string) => PUSHER_COMBO.findIndex((h) => h.clip === clip);

// The katana file is a raw sculpt: grip near (0.26, 0.83), tip down at (-0.48, 0.04),
// curve in the XY plane. Bake the tsuka onto the holder origin and the point onto +Y,
// and roll so +X is the spine (edge on -X). The rotation has to live on the mesh,
// not on the Blade group: a rotated group would aim the tip off the fist axis.
// The hand basis then puts the tip on the fist's +X and the edge down, so a hanging
// arm carries the point forward of the coat.
function alignKatana(obj: THREE.Object3D) {
  const grip = new THREE.Vector3(0.2588, 0.8257, 0.0017);
  const tip = new THREE.Vector3(-0.4831, 0.0396, 0.0003);
  const q = new THREE.Quaternion().setFromUnitVectors(tip.clone().sub(grip).normalize(), new THREE.Vector3(0, 1, 0));
  const edge = new THREE.Vector3(0.727, -0.686, 0).normalize().applyQuaternion(q);
  edge.y = 0;
  if (edge.lengthSq() > 1e-6) q.premultiply(new THREE.Quaternion().setFromUnitVectors(edge.normalize(), new THREE.Vector3(-1, 0, 0)));
  obj.quaternion.copy(q);
  obj.position.copy(grip).applyQuaternion(q).multiplyScalar(-1);
  const g = new THREE.Group();
  g.name = "Blade";
  g.add(obj);
  return g;
}

// Authored fully metallic. There is no environment map, so a metalness of 1
// drops the hamon, ito and gold fittings to black. Keep the albedo in charge.
function presentKatana(root: THREE.Object3D) {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.castShadow = true;
    o.frustumCulled = false;
    const list = Array.isArray(o.material) ? o.material : [o.material];
    const next = list.map((src) => {
      if (!(src instanceof THREE.MeshStandardMaterial)) return src;
      const m = src.clone();
      m.metalnessMap = null;
      m.roughnessMap = null;
      m.metalness = 0.18;
      m.roughness = 0.42;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      m.side = THREE.DoubleSide;
      m.envMapIntensity = 0.25;
      return m;
    });
    o.material = Array.isArray(o.material) ? next : next[0];
  });
}

function Actor({ url, who }: { url: string; who: "warden" | "pusher" }) {
  const gltf = useModel(url);
  const prop = useModel(WEAPON_CFG[who].url);
  const weapon = useMemo(() => {
    const w = prop.scene.clone(true);
    w.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.frustumCulled = false;
      }
    });
    if (who === "pusher") presentKatana(w);
    const holder = new THREE.Group();
    holder.name = "WeaponHolder";
    holder.add(who === "pusher" ? alignKatana(w) : w);
    return holder;
  }, [prop.scene, who]);
  const muzzle = useMemo(() => weapon.getObjectByName("Muzzle") ?? null, [weapon]);
  const blade = useMemo(() => weapon.getObjectByName("Blade") ?? null, [weapon]);
  const scene = useMemo(() => {
    decimateHeavy(gltf.scene);
    const clone = cloneSkeleton(gltf.scene) as THREE.Group;
    clone.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false;
        fixBlendMaterials(o);
        singlePass(o);
        if (who === "pusher") seatEyes(o);
        // Pusher's coat albedo is ~0.08 linear red and vanishes in Mistwood.
        if (who === "pusher" && !Array.isArray(o.material) && o.material?.name === "Coat") {
          const m = (o.material as THREE.MeshStandardMaterial).clone();
          m.color.setRGB(0.3, 0.035, 0.04);
          m.emissive.setRGB(0.09, 0.006, 0.01);
          m.roughness = Math.min(m.roughness, 0.62);
          o.material = m;
        }
      }
    });
    if (who === "pusher") addScalpCap(clone);
    return clone;
  }, [gltf.scene, who]);
  const root = useThree((st) => st.scene);
  // attach in an effect (not in useMemo: StrictMode can build a throwaway
  // clone, and re-parenting there left the prop on the discarded skeleton)
  useLayoutEffect(() => {
    // Pusher's katana is parented to the right-hand bone with the same grip
    // offset as before (WEAPON_CFG + BASE_Q). Hand scale keys are uniform 1,
    // so the blade is not stretched. Warden's gun stays a scene child: it is
    // re-seated from the hand each frame (same offset, no inherited scale).
    if (who === "pusher") {
      const hand = scene.getObjectByName("RightHand");
      if (!hand) return;
      const cfg = WEAPON_CFG.pusher;
      weapon.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      weapon.quaternion.copy(BASE_Q.pusher).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(cfg.rot[0], cfg.rot[1], cfg.rot[2])));
      weapon.scale.setScalar(cfg.scale);
      hand.add(weapon);
      return () => {
        weapon.removeFromParent();
      };
    }
    scene.add(weapon);
    return () => {
      scene.remove(weapon);
    };
  }, [scene, weapon, who]);
  const clips = useMemo(() => (who === "pusher" ? softenKnees(gltf.animations, scene) : gltf.animations), [gltf.animations, scene, who]);
  const strides = useMemo(() => {
    const out: Record<string, number> = {};
    for (const c of clips) {
      if (c.name !== "Walk" && c.name !== "Run") continue;
      const st = strideOf(c, scene);
      if (st > 0.2) out[c.name] = st;
    }
    return out;
  }, [clips, scene]);
  const { actions, mixer } = useAnimations(clips, scene);
  // three's PropertyMixer only writes a bone when the blended value changed,
  // so on held/STEP keys the procedural layers below (additive rotations)
  // would pile up frame after frame. Restore each bone to the mixer's last
  // output when the mixer didn't rewrite it, then let the layers run.
  const boneCache = useMemo(() => {
    const out: { b: THREE.Object3D; base: THREE.Quaternion; last: THREE.Quaternion }[] = [];
    scene.traverse((o) => {
      if ((o as THREE.Bone).isBone) out.push({ b: o, base: o.quaternion.clone(), last: o.quaternion.clone() });
    });
    return out;
  }, [scene]);
  useFrame(() => {
    for (const x of boneCache) {
      if (x.b.quaternion.equals(x.last)) x.b.quaternion.copy(x.base);
      else x.base.copy(x.b.quaternion);
    }
  });
  const fired = useRef(0);
  const trailSeq = useRef(0);
  const pending = useRef<{ at: number; to?: [number, number, number] } | null>(null);
  const trail = useBladeTrail((a, b) => {
    const act = sim.act[who];
    const ci = comboIndex(act?.clip);
    if (who !== "pusher" || !blade || !act || (act.clip !== "Slash" && ci < 0)) return false;
    const t = sim.clock - act.start / 1000;
    const [t0, t1] = ci >= 0 ? PUSHER_COMBO[ci].trail.map((ms) => ms / 1000) : [0.28, 0.5];
    if (t < t0 || t > t1) return false; // only the cut itself
    blade.localToWorld(a.set(0, 0.22, 0));
    blade.localToWorld(b.set(0, 0.48, 0));
    // sweep slightly in front of the body, not through the coat
    if (act.target) {
      const f = wv.set(act.target[0], 0, act.target[2]).sub(scene.getWorldPosition(wv2).setY(0)).normalize().multiplyScalar(0.12);
      a.add(f);
      b.add(f);
    }
    if (trailSeq.current !== act.seq) {
      trailSeq.current = act.seq;
      fxLog.push({ kind: "trail", at: sim.clock });
    }
    return true;
  });
  // Procedural aim for Warden: the baked Aim/Shoot clips keep the arm at the
  // side (Aim == Idle arm pose; Shoot only lifts it ~19deg), so the gun fired
  // from the hip. After the mixer runs, swing the right arm toward the target
  // and straighten forearm/hand so the barrel (hand +Y) lines up with it.
  const arm = useMemo(() => {
    const a = scene.getObjectByName("RightArm");
    const f = scene.getObjectByName("RightForeArm");
    const h = scene.getObjectByName("RightHand");
    if (!a || !f || !h) return null;
    return {
      a,
      f,
      h,
      fRest: f.quaternion.clone(),
      hRest: h.quaternion.clone(),
      la: scene.getObjectByName("LeftArm"),
      lf: scene.getObjectByName("LeftForeArm"),
      lh: scene.getObjectByName("LeftHand"),
      chest: scene.getObjectByName("Spine2"),
    };
  }, [scene]);
  const aimW = useRef(0);
  const swingW = useRef(0);
  // The baked Slash pitches hips+spine ~30deg and buries the head. Pull the
  // torso chain back to the Idle pose, then add a small authored twist/lean,
  // and lunge the whole model (translation only) toward the target.
  const torso = useMemo(() => {
    const idle = clips.find((c) => c.name === "Idle");
    const names = ["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head"];
    const out: { b: THREE.Object3D; q: THREE.Quaternion }[] = [];
    for (const n of names) {
      const b = scene.getObjectByName(n);
      const tr = idle?.tracks.find((t) => t.name === `${n}.quaternion`);
      if (b) out.push({ b, q: tr ? new THREE.Quaternion().fromArray(tr.values, 0) : b.quaternion.clone() });
    }
    return out;
  }, [clips, scene]);
  const lunge = useRef(new THREE.Vector3());
  const hips = useMemo(() => scene.getObjectByName("Hips") ?? null, [scene]);
  const chain = useMemo(() => {
    const get = (n: string) => scene.getObjectByName(n) ?? null;
    return {
      spines: ["Spine", "Spine1", "Spine2"].map(get).filter((b): b is THREE.Object3D => !!b),
      neck: get("Neck"),
      head: get("Head"),
      upLegs: ["LeftUpLeg", "RightUpLeg"].map(get).filter((b): b is THREE.Object3D => !!b),
    };
  }, [scene]);
  const swingFrame = useRef({ fwd: new THREE.Vector3(0, 0, 1), right: new THREE.Vector3(-1, 0, 0), coil: 0 });
  // 0..1 while a Slash1-5 combo clip plays: no keyed arm override or arm
  // spread on those (the retargeted clips were checked as they are)
  const comboW = useRef(0);
  const comboYaw = useRef(0);
  useFrame((_, dt) => {
    if (who !== "pusher") return;
    const act = sim.act.pusher;
    const now = sim.clock;
    const t = act && act.clip === "Slash" && act.target ? now - act.start / 1000 : -1;
    const ci = act?.target ? comboIndex(act.clip) : -1;
    comboW.current += ((ci >= 0 && now * 1000 < act!.until ? 1 : 0) - comboW.current) * Math.min(1, dt * 12);
    const home = scene.parent ? scene.parent.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
    const want = new THREE.Vector3();
    let yawWant = 0;
    if (t >= 0 && act?.target) {
      // old Slash: weight back on the wind-up, step in to sword reach, step back
      want.set(act.target[0] - home.x, 0, act.target[2] - home.z);
      const reach = Math.max(0.75, want.length() - SWORD_REACH);
      want.normalize().multiplyScalar(slashStep(t, reach));
    } else if (act?.target && (ci >= 0 || act.tag)) {
      // combo: run in (Run clip time-scaled to the travel), cut in place, turn and run back
      const dir = new THREE.Vector3(act.target[0] - home.x, 0, act.target[2] - home.z);
      const { dist } = comboRun([home.x, home.y, home.z], act.target);
      const u = now - act.start / 1000;
      const len = (act.until - act.start) / 1000;
      let k = 1;
      if (act.tag === "in") k = THREE.MathUtils.clamp(u / len, 0, 1);
      else if (act.tag === "out") k = u < TURN_S ? 1 : 1 - THREE.MathUtils.clamp((u - TURN_S) / Math.max(0.05, len - 2 * TURN_S), 0, 1); // pivot, run, pivot (she stands still during both turns)
      else if (now * 1000 > act.until + 300) k = 1 - THREE.MathUtils.clamp((now * 1000 - act.until - 300) / 400, 0, 1); // string cut short
      if (dir.lengthSq() > 1e-6) {
        yawWant = Math.atan2(dir.x, dir.z) + (act.tag === "out" && k > 0.001 ? Math.PI : 0);
        want.copy(dir).normalize().multiplyScalar(dist * k);
      }
      if (act.tag === "out" && k <= 0.001 && u > TURN_S) yawWant = 0; // home: face the foes again
    }
    if (scene.parent && want.lengthSq() > 0) {
      want.applyQuaternion(scene.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
      want.divideScalar(scene.parent.getWorldScale(new THREE.Vector3()).x || 1);
    }
    lunge.current.copy(want);
    scene.position.copy(lunge.current);
    // face the foe while running in and cutting, home while running back
    if (scene.parent && yawWant !== 0) {
      const pq = scene.parent.getWorldQuaternion(new THREE.Quaternion());
      yawWant -= new THREE.Euler().setFromQuaternion(pq, "YXZ").y;
    }
    const dy = Math.atan2(Math.sin(yawWant - comboYaw.current), Math.cos(yawWant - comboYaw.current));
    // the 180deg turns before the run back and on arrival are spread over ~TURN_S: capped angular speed
    // (she stands still during them), not a 2-3 frame snap
    const stepYaw = dy * Math.min(1, dt * 14);
    const maxYaw = (Math.PI / (TURN_S * 0.85)) * dt;
    comboYaw.current += Math.max(-maxYaw, Math.min(maxYaw, stepYaw));
    scene.rotation.y = comboYaw.current;
    swingW.current = t >= 0 ? swingEnvelope(t - SWING_LAG.arm) : 0;
    const w = swingW.current;
    if (w < 0.001 || !act?.target || !hips) return;
    // The baked Slash pitches hips+spine ~30deg and buries the head: start
    // from the Idle torso instead, then layer the keyed coil/lean on top.
    for (const { b, q } of torso) b.quaternion.slerp(q, w);
    scene.updateMatrixWorld(true);
    const p = scene.parent ? scene.parent.getWorldPosition(new THREE.Vector3()) : scene.getWorldPosition(new THREE.Vector3());
    const fwd = new THREE.Vector3(act.target[0] - p.x, 0, act.target[2] - p.z);
    if (fwd.lengthSq() < 1e-6) return;
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP);
    // hips lead, spine follows (+20ms); "coil" > 0 turns the chest to the right
    const hipA = THREE.MathUtils.degToRad(keyTrack(SWING_HIPS, t - SWING_LAG.hips));
    const spA = THREE.MathUtils.degToRad(keyTrack(SWING_SPINE, t - SWING_LAG.spine));
    const lean = THREE.MathUtils.degToRad(keyTrack(SWING_LEAN, t - SWING_LAG.spine));
    // pelvis turn; the thighs keep their world orientation so the feet stay put
    const legQ = chain.upLegs.map((b) => b.getWorldQuaternion(new THREE.Quaternion()));
    rotateWorld(hips, new THREE.Quaternion().setFromAxisAngle(UP, -hipA));
    chain.upLegs.forEach((b, i) => setWorldQuat(b, legQ[i]));
    // chest coil + lean spread over the three spine joints
    const n = Math.max(1, chain.spines.length);
    for (const b of chain.spines) {
      rotateWorld(b, new THREE.Quaternion().setFromAxisAngle(UP, -spA / n).multiply(new THREE.Quaternion().setFromAxisAngle(right, -lean / n)));
    }
    // head stabilisation: neck/head counter most of the coil and lean so her
    // eyes stay on the target while the body winds and unwinds under them
    const coil = hipA + spA;
    if (chain.neck) rotateWorld(chain.neck, new THREE.Quaternion().setFromAxisAngle(UP, coil * 0.55).multiply(new THREE.Quaternion().setFromAxisAngle(right, lean * 0.55)));
    if (chain.head) rotateWorld(chain.head, new THREE.Quaternion().setFromAxisAngle(UP, coil * 0.3).multiply(new THREE.Quaternion().setFromAxisAngle(right, lean * 0.3)));
    swingFrame.current.fwd.copy(fwd);
    swingFrame.current.right.copy(right);
    swingFrame.current.coil = coil;
  });
  // Secondary motion layered on the baked clips (after the slash torso, before
  // the arm overrides so aim/slash IK still lands): breathing + weight sway in
  // idle, chest counter-rotation and extra arm swing from the feet's fore/aft
  // split while moving, a step-timed head nod, a lagged (stabilised) head, and
  // Warden's recoil settle. Nothing here touches the legs: no foot slide.
  const sec = useMemo(() => {
    const g = (n: string) => scene.getObjectByName(n) ?? null;
    return {
      spine1: g("Spine1"),
      spine2: g("Spine2"),
      neck: g("Neck"),
      head: g("Head"),
      larm: g("LeftArm"),
      rarm: g("RightArm"),
      lfore: g("LeftForeArm"),
      rfore: g("RightForeArm"),
      ltoe: g("LeftToeBase"),
      rtoe: g("RightToeBase"),
      lfoot: g("LeftFoot"),
      rfoot: g("RightFoot"),
    };
  }, [scene]);
  const secState = useRef({ clock: -1, idleW: 1, moveW: 0, runW: 0, split: 0, headQ: null as THREE.Quaternion | null });
  // Hip sway is a position offset. The mixer skips writes when the clip value
  // holds, so without this the offset would stack every frame.
  const hipPos = useRef({ base: new THREE.Vector3(), last: new THREE.Vector3(), ready: false });
  useFrame(() => {
    const st = secState.current;
    const dt = st.clock < 0 ? 0 : Math.max(0, Math.min(0.1, sim.clock - st.clock));
    st.clock = sim.clock;
    const clip = playing.current;
    const ease = 1 - Math.exp(-dt * 5);
    st.idleW += ((clip === "Idle" || clip === "Guard" || clip === "Aim" ? 1 : 0) - st.idleW) * ease;
    st.moveW += ((clip === "Walk" || clip === "Run" ? 1 : 0) - st.moveW) * ease;
    st.runW += ((clip === "Run" ? 1 : 0) - st.runW) * ease;
    // the chest carries the arms: keep it still while Warden is aiming
    const chestW = who === "warden" ? 1 - aimW.current : 1 - swingW.current;
    scene.updateMatrixWorld(true);
    const bodyQ = scene.getWorldQuaternion(new THREE.Quaternion());
    const rightW = new THREE.Vector3(-1, 0, 0).applyQuaternion(bodyQ);
    const fwdW = new THREE.Vector3(0, 0, 1).applyQuaternion(bodyQ);
    const now = sim.clock + (who === "warden" ? 0 : 1.7);
    const spineRot = (axis: THREE.Vector3, a: number) => {
      if (sec.spine1) rotateWorld(sec.spine1, new THREE.Quaternion().setFromAxisAngle(axis, a * 0.5));
      if (sec.spine2) rotateWorld(sec.spine2, new THREE.Quaternion().setFromAxisAngle(axis, a * 0.5));
    };
    const headRot = (axis: THREE.Vector3, a: number) => {
      if (sec.neck) rotateWorld(sec.neck, new THREE.Quaternion().setFromAxisAngle(axis, a * 0.6));
      if (sec.head) rotateWorld(sec.head, new THREE.Quaternion().setFromAxisAngle(axis, a * 0.4));
    };
    if (st.idleW > 0.01 && chestW > 0.01) {
      const a = st.idleW * chestW;
      const br = Math.sin((now * 2 * Math.PI) / 3.4); // ~18 breaths/min
      const sway = Math.sin((now * 2 * Math.PI) / 5.3);
      spineRot(rightW, 0.03 * br * a); // chest lifts on the inhale
      headRot(rightW, -0.02 * br * a);
      spineRot(fwdW, 0.025 * sway * a); // slow side-to-side weight sway
      headRot(fwdW, -0.02 * sway * a);
      spineRot(UP, 0.02 * Math.sin((now * 2 * Math.PI) / 7.1) * a);
    }
    if (st.moveW > 0.01 && sec.ltoe && sec.rtoe && hips) {
      const inv = new THREE.Matrix4().copy(scene.matrixWorld).invert();
      const zl = sec.ltoe.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv).z;
      const zr = sec.rtoe.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv).z;
      const splitRaw = THREE.MathUtils.clamp((zl - zr) / (0.45 + 0.25 * st.runW), -1, 1); // +1: left foot forward
      st.split += (splitRaw - st.split) * (1 - Math.exp(-dt * 7));
      const split = st.split;
      const m = st.moveW * chestW;
      // A little weight shift only. Bigger hip slides and shoulder cranks
      // lifted the torso off the legs and read as a marionette.
      const pusher = who === "pusher";
      const hipSide = (pusher ? 0.02 : 0.012) * split * m;
      const hipDrop = (pusher ? 0.006 : 0.004) * Math.abs(split) * m;
      const hp = hipPos.current;
      if (!hp.ready) {
        hp.base.copy(hips.position);
        hp.last.copy(hips.position);
        hp.ready = true;
      }
      if (hips.position.distanceToSquared(hp.last) < 1e-8) hips.position.copy(hp.base);
      else hp.base.copy(hips.position);
      hips.updateMatrixWorld(true);
      if (m > 0.02 && hips.parent) {
        const world = hips.getWorldPosition(new THREE.Vector3());
        world.addScaledVector(rightW, hipSide);
        world.y -= hipDrop;
        hips.parent.worldToLocal(world);
        hips.position.copy(world);
        hips.updateMatrixWorld(true);
      }
      hp.last.copy(hips.position);
      const hipRoll = (pusher ? 0.05 : 0.025) * split * m;
      const hipYaw = (pusher ? -0.03 : -0.015) * split * m;
      rotateWorld(hips, new THREE.Quaternion().setFromAxisAngle(fwdW, hipRoll).multiply(new THREE.Quaternion().setFromAxisAngle(UP, hipYaw)));
      // shoulders ease against the pelvis; the clips already swing the arms
      spineRot(fwdW, (pusher ? -0.03 : -0.015) * split * m);
      spineRot(UP, (pusher ? 0.04 : 0.05) * split * m);
      const swing = (pusher ? 0.08 : 0.1) * split * m;
      if (sec.rarm) rotateWorld(sec.rarm, new THREE.Quaternion().setFromAxisAngle(rightW, swing));
      if (sec.larm && !(who === "warden" && aimW.current > 0.01)) rotateWorld(sec.larm, new THREE.Quaternion().setFromAxisAngle(rightW, -swing));
      if (sec.rfore) rotateWorld(sec.rfore, new THREE.Quaternion().setFromAxisAngle(rightW, -swing * 0.35));
      if (sec.lfore && !(who === "warden" && aimW.current > 0.01)) rotateWorld(sec.lfore, new THREE.Quaternion().setFromAxisAngle(rightW, swing * 0.35));
      const a = actions[clip];
      if (a) {
        const ph = a.time / a.getClip().duration;
        headRot(rightW, -(0.04 + 0.025 * st.runW) * Math.cos(ph * 4 * Math.PI) * m);
      }
    } else if (hips) {
      const hp = hipPos.current;
      if (!hp.ready) {
        hp.base.copy(hips.position);
        hp.ready = true;
      } else if (hips.position.distanceToSquared(hp.last) < 1e-8) hips.position.copy(hp.base);
      else hp.base.copy(hips.position);
      hp.last.copy(hips.position);
    }
    // Warden: the body absorbs the recoil and settles (damped)
    const wa = sim.act.warden;
    if (who === "warden" && wa?.clip === "Shoot") {
      const u = sim.clock - wa.start / 1000 - 0.18;
      if (u > 0 && u < 0.7) {
        const k = 0.08 * (1 - Math.exp(-u * 40)) * Math.exp(-u * 6) * Math.cos(u * 13);
        if (sec.spine2) rotateWorld(sec.spine2, new THREE.Quaternion().setFromAxisAngle(rightW, k));
        headRot(rightW, -k * 0.5);
      }
    }
    // The head stays on the neck while walking. Holding it in world space
    // made it float behind the body like it was wired up. The lag is also
    // off during Pusher's combo: the cuts spin the whole body, and holding
    // the head back against that spin only twists the neck.
    if (sec.head) {
      const cur = sec.head.getWorldQuaternion(new THREE.Quaternion());
      if (st.moveW >= 0.45 || comboW.current > 0.5) st.headQ = cur.clone();
      else {
        if (!st.headQ || dt === 0) st.headQ = cur.clone();
        else {
          st.headQ.slerp(cur, 1 - Math.exp(-dt * 16));
          const off = st.headQ.angleTo(cur);
          if (off > 0.18) st.headQ.slerp(cur, 1 - 0.18 / off);
        }
        setWorldQuat(sec.head, st.headQ);
      }
    }
  });
  // Foot locking: the baked Walk/Run stances are short and their sweep isn't
  // constant, so even stride-matched timing let a planted foot drift ~5-9cm.
  // While a foot is low and sweeping back relative to the body it is pinned
  // where it touched down; a two-bone IK (thigh/shin, knee kept in its
  // animated plane, foot orientation kept) absorbs the difference, and the
  // correction eases out after lift-off.
  const legs = useMemo(() => {
    return (["Left", "Right"] as const)
      .map((n) => ({
        up: scene.getObjectByName(`${n}UpLeg`),
        knee: scene.getObjectByName(`${n}Leg`),
        foot: scene.getObjectByName(`${n}Foot`),
        toe: scene.getObjectByName(`${n}ToeBase`),
      }))
      .filter((l): l is { up: THREE.Object3D; knee: THREE.Object3D; foot: THREE.Object3D; toe: THREE.Object3D } => !!(l.up && l.knee && l.foot && l.toe))
      .map((l) => ({ ...l, locked: false, lock: new THREE.Vector3(), off: new THREE.Vector3(), prevToe: new THREE.Vector3(), lo: Infinity }));
  }, [scene]);
  const lockRoot = useRef({ prev: new THREE.Vector3(), clock: -1 });
  useFrame(() => {
    if (!legs.length) return;
    const lr = lockRoot.current;
    scene.updateMatrixWorld(true);
    const rootP = (scene.parent ?? scene).getWorldPosition(new THREE.Vector3());
    const dt = lr.clock < 0 ? 0 : sim.clock - lr.clock;
    const move = rootP.clone().sub(lr.prev).setY(0);
    const fresh = lr.clock < 0 || move.length() > 0.6;
    lr.prev.copy(rootP);
    lr.clock = sim.clock;
    const loco = (playing.current === "Walk" || playing.current === "Run") && swingW.current < 0.01;
    const groundY = rootP.y;
    for (const L of legs) {
      const toe = L.toe.getWorldPosition(new THREE.Vector3());
      const tMove = toe.clone().sub(L.prevToe).setY(0);
      L.prevToe.copy(toe);
      const h = toe.y - groundY;
      if (loco) L.lo = Math.min(L.lo + dt * 0.01, h); // lowest stance height, slowly forgetting
      const moving = move.lengthSq() > 1e-8 && dt > 0;
      const back = moving && tMove.clone().sub(move).dot(move) < 0;
      const low = h < L.lo + 0.022;
      if (!loco || fresh || !moving) L.locked = false;
      else if (!L.locked && low && back) {
        L.locked = true;
        L.lock.copy(toe).add(L.off); // keep any easing-out offset continuous
      } else if (L.locked && (h > L.lo + 0.035 || !back)) L.locked = false;
      const want = L.locked ? L.lock.clone().sub(toe).setY(0) : new THREE.Vector3();
      if (want.length() > 0.42) {
        want.set(0, 0, 0);
        L.locked = false;
      }
      // pinned: follow exactly; released: ease the correction away (~80ms)
      if (L.locked) L.off.copy(want);
      else L.off.multiplyScalar(dt > 0 ? Math.exp(-dt / 0.08) : 0);
      if (L.off.lengthSq() < 1e-8) continue;
      // two-bone IK toward ankle + off
      const footQ = L.foot.getWorldQuaternion(new THREE.Quaternion());
      const H = L.up.getWorldPosition(new THREE.Vector3());
      const K = L.knee.getWorldPosition(new THREE.Vector3());
      const A = L.foot.getWorldPosition(new THREE.Vector3());
      const At = A.clone().add(L.off);
      const l1 = H.distanceTo(K);
      const l2 = K.distanceTo(A);
      const ax = At.clone().sub(H);
      const d = THREE.MathUtils.clamp(ax.length(), Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
      ax.normalize();
      const pole = K.clone().sub(H);
      pole.addScaledVector(ax, -pole.dot(ax));
      if (pole.lengthSq() < 1e-8) continue;
      pole.normalize();
      const u = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
      const v = Math.sqrt(Math.max(0, l1 * l1 - u * u));
      const K2 = H.clone().addScaledVector(ax, u).addScaledVector(pole, v);
      const A2 = H.clone().addScaledVector(ax, d);
      rotateWorld(L.up, new THREE.Quaternion().setFromUnitVectors(K.clone().sub(H).normalize(), K2.clone().sub(H).normalize()));
      const K1 = L.knee.getWorldPosition(new THREE.Vector3());
      const A1 = L.foot.getWorldPosition(new THREE.Vector3());
      rotateWorld(L.knee, new THREE.Quaternion().setFromUnitVectors(A1.clone().sub(K1).normalize(), A2.clone().sub(K1).normalize()));
      setWorldQuat(L.foot, footQ);
    }
  });
  // Pusher's coat sleeves hang inside the coat body in Idle/Walk/Run (hands
  // and forearms sank into the coat at the hips). Swing both upper arms a
  // little away from the body after the mixer; the Slash override blends out.
  const sides = useMemo(() => {
    if (who !== "pusher") return [];
    return (["Left", "Right"] as const)
      .map((n) => ({ a: scene.getObjectByName(`${n}Arm`), f: scene.getObjectByName(`${n}ForeArm`) }))
      .filter((x): x is { a: THREE.Object3D; f: THREE.Object3D } => !!x.a && !!x.f);
  }, [scene, who]);
  useFrame(() => {
    if (who !== "pusher" || !hips || !sides.length) return;
    const w = 1 - Math.max(swingW.current, comboW.current);
    if (w < 0.01) return;
    scene.updateMatrixWorld(true);
    const hp = hips.getWorldPosition(new THREE.Vector3());
    for (const { a, f } of sides) {
      const sh = a.getWorldPosition(new THREE.Vector3());
      const el = f.getWorldPosition(new THREE.Vector3());
      const out = sh.clone().sub(hp).setY(0);
      if (out.lengthSq() < 1e-6) continue;
      out.normalize();
      const d = el.sub(sh).normalize();
      const axis = new THREE.Vector3().crossVectors(d, out);
      if (axis.lengthSq() < 1e-6) continue;
      axis.normalize();
      const rot = new THREE.Quaternion().setFromAxisAngle(axis, ARM_SPREAD * w);
      const worldQ = rot.multiply(a.getWorldQuaternion(new THREE.Quaternion()));
      a.quaternion.copy(a.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(worldQ));
      a.updateMatrixWorld(true);
    }
  });
  // Pusher's slash arm: keyed directions for upper arm, forearm and blade in
  // the (coiled) chest frame, each link lagging the one before it (shoulder ->
  // elbow -> wrist), so the cut whips through rather than swinging as a stick.
  // The upper arm is rolled so the elbow hinge (bone +X) is normal to the
  // arm/forearm plane, i.e. the elbow only ever bends the anatomical way; the
  // wrist reaches the keyed blade direction through deviation + pronation
  // within joint limits, and the sword stays rigidly in the hand.
  useFrame(() => {
    if (who !== "pusher" || !arm) return;
    const act = sim.act.pusher;
    const t = act && act.clip === "Slash" && act.target ? sim.clock - act.start / 1000 : -1;
    if (t < 0 || swingW.current < 0.001) return;
    const { fwd, right, coil } = swingFrame.current;
    const cq = new THREE.Quaternion().setFromAxisAngle(UP, -coil);
    const cr = right.clone().applyQuaternion(cq);
    const cf = fwd.clone().applyQuaternion(cq);
    const toWorld = (v: number[]) => new THREE.Vector3().addScaledVector(cr, v[0]).addScaledVector(UP, v[1]).addScaledVector(cf, v[2]).normalize();
    const tA = t - SWING_LAG.arm;
    const tF = t - SWING_LAG.fore;
    const tH = t - SWING_LAG.hand;
    const U = toWorld(dirTrack(SWING_UPPER, tA));
    const F = toWorld(dirTrack(SWING_FORE, tF));
    const D = toWorld(dirTrack(SWING_BLADE, tH));
    // elbow limit: at most 145deg of flexion
    const ELBOW_MAX = 2.53;
    const ef = U.angleTo(F);
    if (ef > ELBOW_MAX) F.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3().crossVectors(F, U).normalize(), ef - ELBOW_MAX));
    // upper arm: +Y along U, +Z toward the forearm's bend, +X = hinge axis
    let Z = F.clone().addScaledVector(U, -U.dot(F));
    if (Z.lengthSq() < 1e-4) Z = cf.clone().addScaledVector(U, -U.dot(cf));
    Z.normalize();
    const X = new THREE.Vector3().crossVectors(U, Z);
    const upperW = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, U, Z));
    setWorldQuat(arm.a, upperW, swingEnvelope(tA));
    // forearm: aim +Y at F (a pure hinge bend after the roll above)
    const fq = arm.f.getWorldQuaternion(new THREE.Quaternion());
    const fy = new THREE.Vector3(0, 1, 0).applyQuaternion(fq);
    if (fy.angleTo(F) > 1e-4) setWorldQuat(arm.f, new THREE.Quaternion().setFromUnitVectors(fy, F).multiply(fq), swingEnvelope(tF));
    // wrist: blade = hand +X. Express D in the forearm frame, solve
    // deviation (about Z) and pronation (about Y), clamp to joint limits.
    const fw = arm.f.getWorldQuaternion(new THREE.Quaternion());
    const dl = D.clone().applyQuaternion(fw.clone().invert());
    const dev = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(dl.y, -1, 1)), -0.7, 1.3);
    const pro = THREE.MathUtils.clamp(Math.atan2(-dl.z, dl.x), -1.75, 1.75);
    const handL = new THREE.Quaternion().setFromAxisAngle(AX_Y, pro).multiply(new THREE.Quaternion().setFromAxisAngle(AX_Z, dev));
    arm.h.quaternion.slerp(handL, swingEnvelope(tH));
    arm.a.updateMatrixWorld(true);
  });
  useFrame(() => {
    if (who !== "warden" || !arm) return;
    const s = useGame.getState();
    const act = sim.act.warden;
    const shooting = act && act.clip === "Shoot" && sim.clock * 1000 < act.until;
    const aiming = playing.current === "Aim" || shooting;
    let target: [number, number, number] | undefined = shooting ? act.target : undefined;
    if (!target && aiming && s.targetId) target = arenaPoint(s.fighters, s.targetId);
    aimW.current += ((aiming && target ? 1 : 0) - aimW.current) * Math.min(1, 0.25 * Math.max(0.2, sim.timeScale) * 4);
    const w = aimW.current;
    if (w < 0.01 || !target) return;
    // recoil kick right after the shot
    let kick = 0;
    if (shooting) {
      const t = sim.clock - act.start / 1000 - 0.18;
      if (t > 0 && t < 0.2) kick = Math.sin((t / 0.2) * Math.PI) * 0.35;
    }
    const shoulder = arm.a.getWorldPosition(new THREE.Vector3());
    const dir = new THREE.Vector3(...target).sub(shoulder).normalize();
    dir.y += kick;
    dir.normalize();
    const boneY = new THREE.Vector3(0, 1, 0).applyQuaternion(arm.a.getWorldQuaternion(new THREE.Quaternion()));
    const worldQ = new THREE.Quaternion().setFromUnitVectors(boneY, dir).multiply(arm.a.getWorldQuaternion(new THREE.Quaternion()));
    const parentQ = arm.a.parent!.getWorldQuaternion(new THREE.Quaternion());
    const localQ = parentQ.invert().multiply(worldQ);
    arm.a.quaternion.slerp(localQ, w);
    arm.f.quaternion.slerp(new THREE.Quaternion(), w * 0.85);
    arm.h.quaternion.slerp(new THREE.Quaternion(), w * 0.85);
    arm.a.updateMatrixWorld(true);
    // the straightened wrist still left the barrel (hand +Y) ~30deg under the
    // forearm in close-up: pitch the wrist up 12deg while aiming / firing
    const barrel = new THREE.Vector3(0, 1, 0).applyQuaternion(arm.h.getWorldQuaternion(new THREE.Quaternion()));
    const pitchAxis = new THREE.Vector3().crossVectors(barrel, UP);
    if (pitchAxis.lengthSq() > 1e-6) rotateWorld(arm.h, new THREE.Quaternion().setFromAxisAngle(pitchAxis.normalize(), THREE.MathUtils.degToRad(12) * w));
  });
  const gripBones = useMemo(() => {
    const list: { b: THREE.Object3D; q: THREE.Quaternion }[] = [];
    const grips = RIGHT_GRIP;
    for (const [name, q] of grips) {
      const b = scene.getObjectByName(name);
      if (b) list.push({ b, q });
    }
    return list;
  }, [scene]);
  useFrame(() => {
    mixer.timeScale = sim.timeScale;
    // Fingers are unkeyed, so the clip leaves them open. Close the right hand
    // around the grip every frame, after the mixer and the aim overrides.
    for (const { b, q } of gripBones) b.quaternion.copy(q);
    const cfg = WEAPON_CFG[who];
    if (arm) {
      const body = scene.getWorldQuaternion(new THREE.Quaternion());
      const fwdB = new THREE.Vector3(0, 0, 1).applyQuaternion(body);
      const rightB = new THREE.Vector3(-1, 0, 0).applyQuaternion(body);
      const seatWeapon = () => {
        arm.h.updateWorldMatrix(true, false);
        const hp = new THREE.Vector3();
        const hq = new THREE.Quaternion();
        const hsv = new THREE.Vector3();
        arm.h.matrixWorld.decompose(hp, hq, hsv);
        const hs = Math.cbrt(Math.abs(hsv.x * hsv.y * hsv.z)) || 1;
        weapon.position.copy(new THREE.Vector3(...cfg.pos).multiplyScalar(hs).applyQuaternion(hq).add(hp));
        weapon.quaternion.copy(hq).multiply(BASE_Q[who]).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...cfg.rot)));
        weapon.scale.setScalar(cfg.scale);
        scene.updateWorldMatrix(true, false);
        const sp = new THREE.Vector3();
        const sq = new THREE.Quaternion();
        const ss = new THREE.Vector3();
        scene.matrixWorld.decompose(sp, sq, ss);
        weapon.position.copy(scene.worldToLocal(weapon.position.clone()));
        weapon.quaternion.premultiply(sq.invert());
        weapon.scale.setScalar(cfg.scale / (ss.x || 1));
        weapon.updateMatrixWorld(true);
      };
      if (who === "pusher") {
        const pre = [arm.a.quaternion.clone(), arm.f.quaternion.clone(), arm.h.quaternion.clone()];
        const carry = playing.current === "Idle" || playing.current === "Walk" || playing.current === "Run" || playing.current === "";
        if (carry) hangRightArm(arm.a, arm.f, arm.h, fwdB, rightB, "sword", 0);
        // A little of the walk stays in the shoulder so the arm isn't nailed in place.
        // The wrist keeps the carry, so the tip stays forward of the coat.
        const follow = playing.current === "Walk" || playing.current === "Run" ? 0.45 : 0;
        if (follow) {
          arm.a.quaternion.slerp(pre[0], follow);
          arm.f.quaternion.slerp(pre[1], follow * 0.55);
        }
        const sw = swingW.current;
        if (sw > 0.001) {
          arm.a.quaternion.slerp(pre[0], sw);
          arm.f.quaternion.slerp(pre[1], sw);
          arm.h.quaternion.slerp(pre[2], sw);
        }
        // Katana is a child of the hand. Refresh its world matrix after the
        // carry / swing so the trail samples this frame's blade, not last frame's.
        arm.h.updateWorldMatrix(true, true);
      }
      if (who === "warden") {
        const aw = aimW.current;
        const carry = ["", "Idle", "Walk", "Run", "Aim", "Guard"].includes(playing.current);
        if (carry) {
          const pre = [arm.a.quaternion.clone(), arm.f.quaternion.clone(), arm.h.quaternion.clone()];
          hangRightArm(arm.a, arm.f, arm.h, fwdB, rightB, "gun", 0);
          const follow = playing.current === "Walk" || playing.current === "Run" ? 0.7 : 0;
          if (follow) {
            arm.a.quaternion.slerp(pre[0], follow);
            arm.f.quaternion.slerp(pre[1], follow * 0.65);
          }
          if (aw > 0.001) {
            arm.a.quaternion.slerp(pre[0], aw);
            arm.f.quaternion.slerp(pre[1], aw);
            arm.h.quaternion.slerp(pre[2], aw);
          }
        } else if (aw > 0.05) {
          arm.h.updateWorldMatrix(true, false);
          const qh = arm.h.getWorldQuaternion(new THREE.Quaternion());
          const barrel = AX_Y.clone().applyQuaternion(qh);
          const sights = AX_X.clone().applyQuaternion(qh);
          const wantS = UP.clone().addScaledVector(barrel, -barrel.dot(UP));
          if (wantS.lengthSq() > 1e-4) {
            wantS.normalize();
            const signed = Math.atan2(new THREE.Vector3().crossVectors(sights, wantS).dot(barrel), sights.dot(wantS));
            rotateWorld(arm.h, new THREE.Quaternion().setFromAxisAngle(barrel, signed));
          }
        }
        seatWeapon();
      }
    }
    // muzzle flash + tracer fire at the gun's live muzzle position
    const pf = pending.current;
    if (pf && sim.clock >= pf.at) {
      pending.current = null;
      const p = muzzle ? muzzle.getWorldPosition(wv2) : scene.getWorldPosition(wv2).setY(1.3);
      const m: [number, number, number] = [p.x, p.y, p.z];
      spawnFx({ kind: "muzzle", at: sim.clock, dur: 0.05, pos: m, color: "#ffd27a", size: 0.32 });
      if (pf.to) {
        spawnFx({ kind: "tracer", at: sim.clock, dur: 0.14, from: m, to: pf.to, color: "#ffb347" });
        spawnFx({ kind: "flash", at: sim.clock + 0.14, dur: 0.16, pos: pf.to, color: "#ffe2a0", size: 0.22 });
        spawnFx({ kind: "ring", at: sim.clock + 0.14, dur: 0.22, pos: pf.to, color: "#ff9a3c", size: 0.35 });
        spawnHit(sim.clock + 0.14, pf.to, { color: "#ffc46b", power: 0.8, from: m });
      }
    }
    // attack VFX, scheduled once per cue on the shared sim clock
    const act = sim.act[who];
    if (!act || act.seq === fired.current) return;
    const ci = comboIndex(act.clip);
    if (act.clip !== "Shoot" && act.clip !== "Slash" && ci < 0) return;
    fired.current = act.seq;
    const t0 = act.start / 1000;
    const to = act.target;
    if (who === "warden" && act.clip === "Shoot") pending.current = { at: t0 + 0.18, to };
    if (who === "pusher" && act.clip === "Slash" && ci < 0 && to) {
      // old single Slash only (the Slash1-5 combo is driven by comboContacts in the Driver): contact ~70% through the cut
      const tc = t0 + 0.33;
      const big = 1;
      spawnFx({ kind: "flash", at: tc, dur: 0.16, pos: to, color: "#ffe1e1", size: 0.2 * big });
      spawnFx({ kind: "ring", at: tc, dur: 0.24, pos: to, color: "#ff5a6a", size: 0.4 * big });
      const me = scene.parent ? scene.parent.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
      spawnHit(tc, to, { color: "#ffd6d0", power: ci >= 0 && ci < 4 ? 0.6 : 1, from: [me.x, me.y, me.z] });
    }
  });
  const playing = useRef("");
  const lastSeq = useRef(0);
  // combo join waiting to arm: set on the mixer-switch frame, armed by the
  // join-blend layer on the NEXT frame (see shouldArmJoinBlend in sim.ts)
  const pendingJoin = useRef<{ seq: number; ci: number; frame: number } | null>(null);
  useLayoutEffect(() => {
    const idle = actions.Idle;
    if (!idle) return;
    idle.reset().play();
    playing.current = "Idle";
    clipNow[who] = "Idle";
  }, [actions, who]);
  useFrame(() => {
    // time Walk/Run to the real ground speed so planted feet don't slide
    // (both of them while they crossfade)
    for (const name of ["Walk", "Run"]) {
      const a = actions[name];
      const stride = strides[name];
      const comboRunning = who === "pusher" && name === "Run" && !!sim.act.pusher?.tag && sim.clock * 1000 < sim.act.pusher.until;
      const speed = comboRunning ? COMBO_RUN_SPEED : Math.abs(sim.speed);
      if (a && stride && a.isRunning()) a.timeScale = THREE.MathUtils.clamp((speed * a.getClip().duration) / stride, 0.3, 4.5);
    }
    // Slash2's wind-up plays at 0.75x so the join blend has time to unwind
    // before contact (see PUSHER_COMBO in sim.ts); a gentle catch-up after
    // contact keeps the rest of the string on schedule
    if (who === "pusher" && playing.current === "Slash2" && actions.Slash2) {
      const act = sim.act.pusher;
      const elapsed = act?.clip === "Slash2" ? sim.clock - act.start / 1000 : 1;
      actions.Slash2.timeScale = elapsed < PUSHER_COMBO[1].contact / 1000 ? 0.75 : 1.15;
    }
    const want = pickClip(who);
    const seq = sim.act[who]?.seq ?? 0;
    const recue = seq !== lastSeq.current && want === sim.act[who]?.clip;
    lastSeq.current = seq;
    if (!want || (want === playing.current && !recue)) return;
    const next = actions[want];
    if (!next) return;
    const prev = playing.current !== want ? actions[playing.current] : undefined;
    const loop = LOOP_CLIPS.has(want);
    const loco = (n: string) => n === "Walk" || n === "Run";
    // Pusher's combo cuts hard-switch in the mixer; the inertial join blend
    // above owns the transition (a crossfade here whip-snaps, see there)
    const comboJoin = who === "pusher" && comboIndex(want) >= 0;
    // longer blends between the looping states, short ones into attacks
    const fade = !loop ? 0.12 : !LOOP_CLIPS.has(playing.current) ? 0.28 : loco(want) && loco(playing.current) ? 0.25 : 0.3;
    next.reset();
    next.timeScale = want === "Slash2" ? 0.75 : 1;
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    next.clampWhenFinished = !loop;
    // walk <-> run start in step: same phase of the cycle, so feet don't pop
    if (prev && loco(want) && loco(playing.current)) next.time = (prev.time / prev.getClip().duration) * next.getClip().duration;
    next.play();
    if (comboJoin) {
      prev?.stop();
      pendingJoin.current = { seq, ci: comboIndex(want), frame: sim.frames };
    }
    else if (prev) prev.crossFadeTo(next, fade, false);
    else next.fadeIn(fade);
    playing.current = want;
    clipNow[who] = want;
  });
  // Coat hem, hair, and wrist twist are extra bones with no clip keys. The
  // mixer leaves them at rest (boneCache just restored that), and this lags
  // them behind her movement. Twist is only the hand's rotation past idle,
  // so the sleeves stay where they were weighted.
  const clothBones = useMemo(() => {
    if (who !== "pusher") return null;
    const g = (n: string) => scene.getObjectByName(n);
    const coat = ["CoatFL", "CoatFR", "CoatBL", "CoatBR"].map(g);
    const hairB = ["HairL", "HairR", "HairB", "HairF", "HairT"].map(g);
    if (coat.some((b) => !b)) return null;
    return {
      coat: coat as THREE.Object3D[],
      hair: hairB.every(Boolean) ? (hairB as THREE.Object3D[]) : [],
      hips: g("Hips"),
      lFoot: g("LeftFoot"),
      rFoot: g("RightFoot"),
      lHand: g("LeftHand"),
      rHand: g("RightHand"),
      lTwist: g("LeftForeArmTwist"),
      rTwist: g("RightForeArmTwist"),
      lRest: g("LeftHand")?.quaternion.clone() ?? null,
      rRest: g("RightHand")?.quaternion.clone() ?? null,
    };
  }, [scene, who]);
  const clothSt = useRef({
    prev: new THREE.Vector3(),
    ready: false,
    drag: 0,
    sway: 0,
    clock: -1,
  });
  useFrame(() => {
    const c = clothBones;
    if (!c?.hips) return;
    const st = clothSt.current;
    const dt = st.clock < 0 ? 0 : Math.min(0.05, Math.max(0, sim.clock - st.clock));
    st.clock = sim.clock;
    scene.updateMatrixWorld(true);
    const pos = c.hips.getWorldPosition(new THREE.Vector3());
    if (!st.ready || dt <= 0) {
      st.prev.copy(pos);
      st.ready = true;
      return;
    }
    const vel = pos.clone().sub(st.prev);
    st.prev.copy(pos);
    const spd = Math.hypot(vel.x, vel.z) / dt;
    const k = 1 - Math.exp(-dt * 5);
    st.drag += (Math.min(0.7, spd * 0.11) - st.drag) * k;
    // cloth axes follow the model itself, not the explore yaw: in battle she
    // faces the foe (comboYaw), and sim.yaw would pitch the coat sideways
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(scene.getWorldQuaternion(new THREE.Quaternion())).setY(0);
    if (fwd.lengthSq() < 1e-6) fwd.set(-Math.sin(sim.yaw), 0, -Math.cos(sim.yaw));
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP);
    let split = 0;
    if (c.lFoot && c.rFoot) {
      split = c.lFoot.getWorldPosition(new THREE.Vector3()).sub(c.rFoot.getWorldPosition(new THREE.Vector3())).dot(fwd);
    }
    st.sway += (Math.max(-0.28, Math.min(0.28, split * 0.85)) - st.sway) * (1 - Math.exp(-dt * 8));
    const flutter = Math.sin(sim.clock * 6.5) * (0.02 + Math.min(0.05, spd * 0.008));
    // during the combo the feet spin in place, so foot-split sway is noise,
    // not gait: damp the procedural cloth rather than let it fight the cuts
    const amp = 1 - 0.55 * comboW.current;
    const pitch = (st.drag + flutter) * amp;
    const sway = st.sway * amp;
    const coatAmp = [1, 1, 1.25, 1.25];
    const coatSide = [1, -1, 1, -1];
    c.coat.forEach((b, i) => {
      const q = new THREE.Quaternion().setFromAxisAngle(right, pitch * coatAmp[i]);
      q.multiply(new THREE.Quaternion().setFromAxisAngle(fwd, coatSide[i] * (0.12 + sway)));
      rotateWorld(b, q);
    });
    const hairAmp = [1.1, 1.1, 1.6, 0.35, 1.35];
    const hairSide = [1, -1, 0, 0, 0];
    c.hair.forEach((b, i) => {
      const q = new THREE.Quaternion().setFromAxisAngle(right, Math.min(0.65, pitch * hairAmp[i] * 0.85));
      if (hairSide[i]) q.multiply(new THREE.Quaternion().setFromAxisAngle(fwd, hairSide[i] * sway * 1.6));
      rotateWorld(b, q);
    });
    // Wrist roll only: the twist bones sit on the forearm and should follow
    // pronation, not the whole hand swing. Rest pose is identity, so this
    // is a fraction of the hand's roll past its bind quaternion.
    const roll = (hand: THREE.Object3D | null, bone: THREE.Object3D | null, rest: THREE.Quaternion | null) => {
      if (!hand || !bone || !rest) return;
      const delta = rest.clone().invert().multiply(hand.quaternion);
      const tw = new THREE.Quaternion(0, delta.y, 0, delta.w);
      if (tw.lengthSq() < 1e-8) return;
      tw.normalize();
      if (tw.w < 0) tw.set(-tw.x, -tw.y, -tw.z, -tw.w);
      bone.quaternion.identity().slerp(tw, 0.55);
    };
    roll(c.lHand ?? null, c.lTwist ?? null, c.lRest);
    roll(c.rHand ?? null, c.rTwist ?? null, c.rRest);
  });
  // Inertial join blend for Pusher's Slash1-5 string. The five cuts are
  // separate Mixamo clips: each ends in a follow-through pose up to ~140deg
  // (hips) away from the next cut's wind-up pose, and the spin cuts rotate
  // through the antipode of the previous pose, so a mixer crossfade flips
  // its slerp path mid-join and whip-snaps the whole body in one frame
  // (measured ~160deg in a single frame at Slash1->Slash2 with the old
  // 0.12s crossfade; a longer crossfade only shrinks the flip). Instead the
  // mixer hard-switches and this layer decays a per-bone pose offset:
  // output = slerp(offset, identity, ease(u)) * clipPose, where offset is
  // captured against the switch frame's final pose so the first blended frame is exactly that pose
  // and the offset unwinds along a fixed axis into the new cut. No path
  // flip, contact poses land pure (offset is ~gone by each contact), and
  // join angular speeds stay in the clips' own range. Only bones the combo
  // clips actually key are blended; coat/hair/twist bones stay procedural.
  // This layer runs at the END of the frame (registered just before the
  // bone-cache remember, after arm-hang/head-lag/foot-IK/cloth): the
  // snapshot is the final rendered pose and the offset is applied over the
  // final procedural pose, so a procedural layer switching on/off at a join
  // no longer pops for one frame. Contact poses are unchanged (offset is
  // ~gone by each contact).
  const blendBones = useMemo(() => {
    if (who !== "pusher") return [];
    const keyed = new Set<string>();
    for (const c of clips) {
      if (comboIndex(c.name) < 0) continue;
      for (const tr of c.tracks) keyed.add(tr.name.slice(0, tr.name.lastIndexOf(".")));
    }
    return boneCache.map((x) => x.b).filter((b) => keyed.has(b.name));
  }, [boneCache, clips, who]);
  const blendSnap = useRef(new Map<THREE.Object3D, { q: THREE.Quaternion; p: THREE.Vector3 }>());
  const joinBlend = useRef<{
    seq: number;
    start: number;
    dur: number;
    off: Map<THREE.Object3D, { q: THREE.Quaternion; p: THREE.Vector3 }>;
  } | null>(null);
  useFrame(() => {
    if (who !== "pusher" || !blendBones.length) return;
    const act = sim.act.pusher;
    const ci = comboIndex(playing.current);
    // Arm on the first frame the mixer has actually SAMPLED the new cut.
    // playing.current flips in the switch layer above, but that layer runs
    // after the mixer in the same frame, so arming then captured the
    // previous pose against itself (~identity offset) and the new cut's
    // first sampled pose popped in unblended the next frame. The snapshot
    // still holds the switch frame's final pose here, so the offset now
    // cancels the real pop and the first blended frame repeats that pose.
    const pending = pendingJoin.current;
    if (
      pending &&
      ci >= 0 &&
      act &&
      act.seq === pending.seq &&
      act.clip === playing.current &&
      joinBlend.current?.seq !== act.seq &&
      shouldArmJoinBlend(pending.frame, sim.frames)
    ) {
      pendingJoin.current = null;
      const off = new Map<THREE.Object3D, { q: THREE.Quaternion; p: THREE.Vector3 }>();
      for (const b of blendBones) {
        const s = blendSnap.current.get(b);
        if (!s) continue;
        off.set(b, { q: s.q.clone().multiply(b.quaternion.clone().invert()), p: s.p.clone() });
      }
      joinBlend.current = { seq: act.seq, start: sim.clock, dur: PUSHER_COMBO[pending.ci].blend, off };
    } else if (pending && (!act || act.seq !== pending.seq || ci < 0)) {
      pendingJoin.current = null; // superseded before it could arm
    }
    const jb = joinBlend.current;
    if (jb && ci >= 0) {
      const e = joinBlendEase((sim.clock - jb.start) / jb.dur);
      if (e < 1) {
        for (const b of blendBones) {
          const o = jb.off.get(b);
          if (!o) continue;
          b.quaternion.premultiply(o.q.clone().slerp(IDENTITY_Q, e));
          b.position.lerpVectors(o.p, b.position, e);
        }
      } else joinBlend.current = null;
    } else if (ci < 0) joinBlend.current = null;
    // snapshot this frame's final pose: the next join starts from it
    for (const b of blendBones) {
      const s = blendSnap.current.get(b);
      if (s) {
        s.q.copy(b.quaternion);
        s.p.copy(b.position);
      } else blendSnap.current.set(b, { q: b.quaternion.clone(), p: b.position.clone() });
    }
  });
  // remember what this frame left on each bone (see boneCache)
  useFrame(() => {
    for (const x of boneCache) x.last.copy(x.b.quaternion);
  });
  // Pusher's very dark skin under a side key read as a black face: a small,
  // short-range warm face light sits between her head and the camera.
  const faceLight = useMemo(() => {
    if (who !== "pusher") return null;
    const l = new THREE.PointLight("#ffd9b8", 0.45, 1.4, 2);
    l.name = "FaceLight";
    return l;
  }, [who]);
  const camera = useThree((st) => st.camera);
  useFrame(() => {
    if (!faceLight || !sec.head) return;
    const hp = sec.head.getWorldPosition(new THREE.Vector3());
    hp.y += 0.08;
    const toCam = camera.position.clone().sub(hp);
    toCam.y = 0;
    if (toCam.lengthSq() < 1e-6) toCam.set(0, 0, 1);
    faceLight.position.copy(hp).addScaledVector(toCam.normalize(), 0.42).add(new THREE.Vector3(0, 0.12, 0));
  });
  useEffect(() => {
    if (!faceLight) return;
    root.add(faceLight);
    return () => {
      root.remove(faceLight);
    };
  }, [root, faceLight]);
  useEffect(() => {
    root.add(trail); // world-space ribbon, so it lives at scene root
    return () => {
      root.remove(trail);
    };
  }, [root, trail]);
  return <primitive object={scene} />;
}

// Pusher's Walk/Run keys fold the trailing knee ~120° into the long coat, so
// the coat skin pinches and flares (no coat bones; it rides the leg bones).
// Clamp knee and thigh swing away from bind pose.
function softenKnees(src: THREE.AnimationClip[], root: THREE.Object3D) {
  const q = new THREE.Quaternion();
  return src.map((clip) => {
    if (clip.name !== "Walk" && clip.name !== "Run") return clip;
    const c = clip.clone();
    for (const tr of c.tracks) {
      const m = /(?:^|[.|/])((?:Left|Right)(?:Up)?Leg)\.quaternion$/.exec(tr.name);
      if (!m) continue;
      const bone = root.getObjectByName(m[1]);
      if (!bone) continue;
      const rest = bone.quaternion;
      // clamp swing away from bind pose so the back foot stays low and the coat hangs
      const knee = !m[1].includes("Up");
      // source maxima: Walk thigh 26/knee 36, Run thigh 40/knee 48 degrees.
      // The hem now has its own bones, so the stride can stay long. Only the
      // fold that still punches through the coat gets eased.
      const max = THREE.MathUtils.degToRad(knee ? (clip.name === "Run" ? 44 : 34) : clip.name === "Run" ? 36 : 26);
      const v = tr.values;
      // Scale the whole swing down proportionally (not a hard clamp): a clamp
      // pinned the legs at the limit for several frames, so the stance foot
      // stopped sweeping back and slid with the body.
      let peak = 0;
      for (let i = 0; i < v.length; i += 4) peak = Math.max(peak, q.set(v[i], v[i + 1], v[i + 2], v[i + 3]).angleTo(rest));
      const k = peak > max ? max / peak : 1;
      for (let i = 0; i < v.length; i += 4) {
        q.set(v[i], v[i + 1], v[i + 2], v[i + 3]);
        if (k < 1) {
          const key = q.clone();
          q.copy(rest).slerp(key, k);
        }
        v[i] = q.x;
        v[i + 1] = q.y;
        v[i + 2] = q.z;
        v[i + 3] = q.w;
      }
    }
    return c;
  });
}

function Warden() {
  return <Actor url={WARDEN_URL} who="warden" />;
}

function Pusher() {
  return <Actor url={PUSHER_URL} who="pusher" />;
}

// trippy.glb has no skeleton and no clips: it is rigid parts (ArmR, CuffR,
// GloveR...). Build a shoulder pivot in code and drive a procedural punch:
// wind-up, lunge + arm thrust toward the target, impact burst, recover.
// trippy.glb has no skeleton and no clips: it is rigid parts (ArmR, CuffR,
// GloveR, ArmL, GloveL...). Build shoulder pivots in code and drive
// procedural moves keyed by the act clip:
//   Punch     right jab (basic attack)
//   Punch2    right-left double jab (Trippy Toppy Trouble)
//   GlowPunch charged glowing jab (Ant Strength)
//   Pound     both fists overhead, slam the ground (Ground Pound)
const TRIPPY_LEN: Record<string, number> = { Punch: 0.72, Punch2: 1.0, GlowPunch: 0.85, Pound: 0.9 };

function shoulderPivot(root: THREE.Object3D, parts: string[], name: string) {
  const arm = root.getObjectByName(parts[0]);
  const piv = new THREE.Group();
  piv.name = name;
  if (!arm) return piv;
  root.updateMatrixWorld(true);
  const a = arm.localToWorld(new THREE.Vector3(0, 0.15, 0));
  const b = arm.localToWorld(new THREE.Vector3(0, -0.15, 0));
  const top = a.y > b.y ? a : b;
  root.worldToLocal(top);
  piv.position.copy(top);
  root.add(piv);
  piv.updateMatrixWorld(true);
  for (const n of parts) {
    const o = root.getObjectByName(n);
    if (o) piv.attach(o);
  }
  return piv;
}

// Hip pivot at the top of a rigid leg, carrying the leg's boot and lace.
// Trippy's model is drawn at this scale; the gait works in model units
const TRIPPY_SCALE = 0.95;
function hipPivot(root: THREE.Object3D, parts: string[], name: string) {
  const leg = root.getObjectByName(parts[0]);
  const piv = new THREE.Group();
  piv.name = name;
  if (!leg) return piv;
  root.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(leg);
  const top = new THREE.Vector3((bb.min.x + bb.max.x) / 2, bb.max.y, (bb.min.z + bb.max.z) / 2);
  root.worldToLocal(top);
  piv.position.copy(top);
  root.add(piv);
  piv.updateMatrixWorld(true);
  for (const n of parts) {
    const o = root.getObjectByName(n);
    if (o) piv.attach(o);
  }
  return piv;
}

// Pivot at the bottom (or top) centre of the named parts, re-parenting them.
// Works for names that are already pivots (nested pivots).
function basePivot(root: THREE.Object3D, parts: string[], name: string, at: "min" | "max", boxOf = parts.slice(0, 1)) {
  const piv = new THREE.Group();
  piv.name = name;
  root.updateMatrixWorld(true);
  const objs = parts.map((n) => root.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o);
  if (!objs.length) return piv;
  const bb = new THREE.Box3();
  for (const n of boxOf) {
    const o = root.getObjectByName(n);
    if (o) bb.expandByObject(o);
  }
  if (bb.isEmpty()) for (const o of objs) bb.expandByObject(o);
  const p = new THREE.Vector3((bb.min.x + bb.max.x) / 2, at === "min" ? bb.min.y : bb.max.y, (bb.min.z + bb.max.z) / 2);
  const parent = objs[0].parent ?? root;
  parent.worldToLocal(p);
  piv.position.copy(p);
  parent.add(piv);
  piv.updateMatrixWorld(true);
  for (const o of objs) piv.attach(o);
  return piv;
}
type Spring = { x: number; v: number };
/** Damped spring toward target (semi-implicit Euler). */
function springTo(s: Spring, target: number, dt: number, k = 140, c = 13) {
  if (dt <= 0) return s.x;
  s.v += (-k * (s.x - target) - c * s.v) * dt;
  s.x += s.v * dt;
  return s.x;
}

// Trippy's melee step-in toward the target: [in start, in end, out start, out end] (s)
const TRIPPY_DASH: Record<string, [number, number, number, number]> = {
  Punch: [0, 0.26, 0.5, 0.72],
  Punch2: [0, 0.26, 0.8, 1.0],
  GlowPunch: [0.12, 0.36, 0.62, 0.85],
};
// stop this far (m) from the target's centre so the extended glove lands on it
const TRIPPY_REACH = 1.25;

/** 0..1 jab curve: wind-up (negative), snap out, recover. */
function jab(t: number, at: number) {
  const u = t - at;
  if (u < -0.16 || u > 0.42) return { k: 0, wind: 0 };
  if (u < 0) return { k: 0, wind: Math.sin(((u + 0.16) / 0.16) * Math.PI * 0.5) };
  if (u < 0.12) {
    const v = u / 0.12;
    return { k: 1 - (1 - v) * (1 - v), wind: 1 - v };
  }
  return { k: Math.max(0, 1 - (u - 0.12) / 0.3), wind: 0 };
}

function TrippyRigid() {
  const url = "/models/trippy.glb?v=3";
  const gltf = useModel(url);
  const { model, pivR, pivL, hipL, hipR, ankL, ankR, gloves, chest, head, ants } = useMemo(() => {
    const clone = gltf.scene.clone(true);
    clone.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        if (!Array.isArray(o.material) && o.material?.name === "Boot") o.material = trippyBootMaterial(o.geometry);
      }
    });
    const root = clone.getObjectByName("Trippy") ?? clone;
    const r = shoulderPivot(root, ["ArmR", "CuffR", "GloveR"], "ShoulderR");
    const l = shoulderPivot(root, ["ArmL", "GloveL"], "ShoulderL");
    const hl = hipPivot(root, ["LegL", "BootL", "LaceL"], "HipL");
    const hr = hipPivot(root, ["LegR", "BootR", "LaceR"], "HipR");
    // ankles: the boots counter-rotate against the rigid leg so a planted
    // boot stays flat instead of rocking (and sliding) on its corner
    const ankL = basePivot(root, ["BootL", "LaceL"], "AnkleL", "max", ["BootL"]);
    const ankR = basePivot(root, ["BootR", "LaceR"], "AnkleR", "max", ["BootR"]);
    // secondary-motion pivots: chest (everything above the abdomen, arms
    // included) twists/breathes; head and antennae ride it with spring lag
    const ants = ["AntL", "AntR"].map((n) => basePivot(root, [n], n + "Piv", "min"));
    const head = basePivot(root, ["Head", "BigEye", "Shine", "AntLPiv", "AntRPiv"], "HeadPiv", "min");
    const chest = basePivot(root, ["Torso", "Scarf1", "Scarf2", "Scarf3", "HeadPiv", "ShoulderR", "ShoulderL"], "ChestPiv", "min");
    // own glove materials so the glow variant can light them up
    const gl: THREE.MeshStandardMaterial[] = [];
    for (const n of ["GloveR", "GloveL"]) {
      const g = root.getObjectByName(n);
      if (g instanceof THREE.Mesh) {
        g.material = (g.material as THREE.MeshStandardMaterial).clone();
        gl.push(g.material as THREE.MeshStandardMaterial);
      }
    }
    return { model: clone, pivR: r, pivL: l, hipL: hl, hipR: hr, ankL, ankR, gloves: gl, chest, head, ants };
  }, [gltf.scene]);
  // procedural walk: rigid legs swing from the hips with the phase advanced
  // by distance travelled, so the planted boot moves exactly with the ground
  const gait = useRef({ phase: 0, amp: 0, v: 0, clock: -1, x: 0, z: 0 });
  // hip -> ankle geometry (model units, Trippy faces +Z): the ankle sits a
  // little forward of the hip, so the hip angle for a boot offset z is
  // beta - asin((f + z) / R), not asin(z / drop) -- that slanted arc made the
  // planted boot creep forward and sink through the stance
  const leg = useMemo(() => {
    model.updateMatrixWorld(true);
    const hp = hipL.getWorldPosition(new THREE.Vector3());
    const ap = ankL.getWorldPosition(new THREE.Vector3());
    let h = hp.y - ap.y;
    let f = ap.z - hp.z;
    if (!(h > 0.05)) [h, f] = [Math.max(0.3, hipL.position.y * 0.95), 0];
    const R = Math.hypot(h, f);
    return { h, f, R, beta: Math.atan2(f, h) };
  }, [model, hipL, ankL]);
  const hipBase = useMemo(() => [hipL.position.clone(), hipR.position.clone()], [hipL, hipR]);
  const body = useRef<THREE.Group>(null);
  const fired = useRef<Set<string>>(new Set());
  const springs = useRef({ y: { x: 0, v: 0 }, z: { x: 0, v: 0 }, pitch: { x: 0, v: 0 }, idleW: 1 });
  const sideL = useMemo(() => Math.sign(pivL.position.x - pivR.position.x) || 1, [pivL, pivR]);
  // each arm's hanging direction in its pivot's parent space (pivot -> glove)
  const hang = useRef(new Map<string, THREE.Vector3>());
  const base = useRef(new Map<string, THREE.Vector3>([
    [pivR.name, pivR.position.clone()],
    [pivL.name, pivL.position.clone()],
  ]));
  useLayoutEffect(() => {
    model.updateMatrixWorld(true);
    for (const [piv, n] of [[pivR, "GloveR"], [pivL, "GloveL"]] as const) {
      const gl = model.getObjectByName(n);
      if (!gl || !piv.parent) continue;
      const c = new THREE.Box3().setFromObject(gl).getCenter(new THREE.Vector3());
      hang.current.set(piv.name, piv.parent.worldToLocal(c).sub(piv.position).normalize());
    }
  }, [model, pivR, pivL]);
  const gloveR = useMemo(() => model.getObjectByName("GloveR") ?? null, [model]);
  const gloveL = useMemo(() => model.getObjectByName("GloveL") ?? null, [model]);
  useFrame(() => {
    const act = sim.act.trippy;
    const g = body.current;
    if (!g) return;
    // --- gait ---
    // Each leg's phase runs on distance travelled. Stance (first half): the
    // boot sweeps back under the hip at exactly the ground speed, so it stays
    // planted; swing (second half): it lifts and returns forward. Rigid legs:
    // the boot's offset z maps to a hip angle (see leg).
    const gs = gait.current;
    const wp = (g.parent ?? g).getWorldPosition(new THREE.Vector3());
    const dtc = gs.clock < 0 ? 0 : sim.clock - gs.clock;
    let moved = gs.clock < 0 ? 0 : Math.hypot(wp.x - gs.x, wp.z - gs.z);
    if (moved > 0.6) moved = 0; // teleport (battle placement, region change)
    gs.clock = sim.clock;
    gs.x = wp.x;
    gs.z = wp.z;
    if (dtc > 0) gs.v += (moved / dtc - gs.v) * Math.min(1, dtc * 12);
    const stepWant = Math.min(1, gs.v / 1.0) * Math.min(0.78, 0.3 + 0.07 * gs.v);
    gs.amp += (stepWant - gs.amp) * Math.min(1, dtc * 8); // step length (m)
    const step = gs.amp;
    if (step > 0.02) gs.phase = (gs.phase + moved / (2 * step)) % 1;
    const legAt = (ph: number) => {
      const p = ((ph % 1) + 1) % 1;
      if (p < 0.5) return { z: step / 2 - step * (p / 0.5), lift: 0, stance: true };
      const u = (p - 0.5) / 0.5;
      // Hermite swing whose end slopes match the stance sweep: the boot leaves
      // and meets the ground at zero world speed (a smoothstep swing started
      // and ended at the body's speed, scuffing ~4-7cm at lift-off/touch-down)
      const u2 = u * u;
      const u3 = u2 * u;
      const z = -step / 2 * (2 * u3 - 3 * u2 + 1) - step * (u3 - 2 * u2 + u) + step / 2 * (3 * u2 - 2 * u3) - step * (u3 - u2);
      return { z, lift: Math.sin(Math.PI * u), stance: false };
    };
    const lr = legAt(gs.phase);
    const ll = legAt(gs.phase + 0.5);
    const angOf = (z: number) => Math.asin(Math.max(-0.95, Math.min(0.95, (leg.f + z / TRIPPY_SCALE) / leg.R))) - leg.beta;
    const thR = angOf(lr.z);
    const thL = angOf(ll.z);
    const theta = thR;
    hipR.rotation.set(-thR, 0, 0);
    hipL.rotation.set(-thL, 0, 0);
    ankR.rotation.set(thR * (1 - 0.4 * lr.lift), 0, 0);
    ankL.rotation.set(thL * (1 - 0.4 * ll.lift), 0, 0);
    const liftH = Math.min(0.07, step * 0.12);
    hipR.position.copy(hipBase[1]).setY(hipBase[1].y + liftH * lr.lift);
    hipL.position.copy(hipBase[0]).setY(hipBase[0].y + liftH * ll.lift);
    // keep the stance boot on the ground: hips drop as the stance leg tilts
    const gaitDrop = step > 0.02 ? TRIPPY_SCALE * leg.h - TRIPPY_SCALE * leg.R * Math.cos(leg.beta + (lr.stance ? thR : thL)) : 0;
    let kR = 0;
    let kL = 0;
    let wind = 0;
    let lift = 0; // Pound: both arms overhead (1) then slammed down (-0.3)
    let glow = 0;
    const len = act ? TRIPPY_LEN[act.clip] : undefined;
    const t = act ? sim.clock - act.start / 1000 : -1;
    const hit = (key: string, from: THREE.Object3D | null, color: string, ring: string, size = 1) => {
      if (!act || fired.current.has(`${act.seq}:${key}`)) return;
      fired.current.add(`${act.seq}:${key}`);
      g.updateMatrixWorld(true);
      const p = from ? new THREE.Box3().setFromObject(from).getCenter(new THREE.Vector3()) : null;
      if (p) spawnFx({ kind: "flash", at: sim.clock, dur: 0.12, pos: [p.x, p.y, p.z], color: "#fff4fb", size: 0.13 * size });
      if (p) spawnFx({ kind: "ring", at: sim.clock, dur: 0.16, pos: [p.x, p.y, p.z], color: ring, size: 0.12 * size });
      if (act.target) {
        spawnFx({ kind: "flash", at: sim.clock + 0.05, dur: 0.18, pos: act.target, color, size: 0.24 * size });
        spawnFx({ kind: "ring", at: sim.clock + 0.05, dur: 0.26, pos: act.target, color: ring, size: 0.42 * size });
        const me = (g.parent ?? g).getWorldPosition(new THREE.Vector3());
        spawnHit(sim.clock + 0.05, act.target, { color, power: size, from: [me.x, me.y, me.z] });
      }
    };
    if (act && len !== undefined && t >= 0 && t < len) {
      if (act.clip === "Punch" || act.clip === "GlowPunch") {
        const at = act.clip === "GlowPunch" ? 0.42 : 0.3;
        const j = jab(t, at);
        kR = j.k;
        wind = j.wind;
        if (act.clip === "GlowPunch") glow = Math.min(1, t / 0.35) * (t < at + 0.3 ? 1 : Math.max(0, 1 - (t - at - 0.3) / 0.15));
        if (t >= at + 0.1) hit("r", gloveR, act.clip === "GlowPunch" ? "#fff0a8" : "#ffd1f4", act.clip === "GlowPunch" ? "#ffcf3f" : "#ff4fd8", act.clip === "GlowPunch" ? 1.4 : 1);
      } else if (act.clip === "Punch2") {
        const a = jab(t, 0.3);
        const b = jab(t, 0.62);
        kR = a.k;
        kL = b.k;
        wind = Math.max(a.wind, b.wind) * 0.7;
        if (t >= 0.4) hit("r", gloveR, "#ffd1f4", "#ff4fd8");
        if (t >= 0.72) hit("l", gloveL, "#ffd1f4", "#c04bff");
      } else if (act.clip === "Pound") {
        if (t < 0.4) lift = Math.sin((t / 0.4) * Math.PI * 0.5);
        else if (t < 0.52) lift = 1 - 1.3 * ((t - 0.4) / 0.12);
        else lift = -0.3 * Math.max(0, 1 - (t - 0.52) / 0.38);
        if (t >= 0.52 && !fired.current.has(`${act.seq}:pound`)) {
          fired.current.add(`${act.seq}:pound`);
          const p = g.getWorldPosition(new THREE.Vector3());
          spawnFx({ kind: "ring", at: sim.clock, dur: 0.45, pos: [p.x, 0.06, p.z], color: "#ff9a3c", size: 1.4, flat: true });
          spawnFx({ kind: "ring", at: sim.clock + 0.12, dur: 0.5, pos: [sim.arenaX, 0.06, sim.arenaZ - 2.2], color: "#ff6a3c", size: 2.2, flat: true });
          spawnFx({ kind: "flash", at: sim.clock + 0.12, dur: 0.2, pos: [sim.arenaX, 0.5, sim.arenaZ - 2.2], color: "#ffd2a0", size: 0.18 });
          // the shockwave reaches the foe line: every living foe is hit
          const st = useGame.getState();
          for (const f of st.fighters) {
            if (f.side !== "enemy" || f.vigor <= 0) continue;
            const fp = arenaPoint(st.fighters, f.id);
            if (fp) spawnHit(sim.clock + 0.12, [fp[0], 0.35, fp[2]], { color: "#ffb36b", power: 1.1, radius: 0.6, from: [p.x, 0, p.z] });
          }
        }
      }
    }
    for (const m of gloves) {
      m.emissive.setRGB(1.0 * glow, 0.75 * glow, 0.2 * glow);
      m.emissiveIntensity = 1 + 2.5 * glow;
    }
    // arms: hanging -> forward (+Z is Trippy's front); Pound raises both overhead
    const up = Math.max(0, lift);
    for (const pv of [pivR, pivL]) {
      const b0 = base.current.get(pv.name);
      if (b0) pv.position.copy(b0);
    }
    pivR.rotation.set(-2.6 * up + (lift < 0 ? 1.2 * lift : 0), 0, 0);
    pivL.rotation.set(-2.6 * up + (lift < 0 ? 1.2 * lift : 0), 0, 0);
    // jabs: aim each arm straight at the target (robust to the model's
    // authored axes), fully extended at k=1
    if (act?.target && (kR > 0 || kL > 0)) {
      for (const [piv, kk, glove] of [[pivR, kR, gloveR], [pivL, kL, gloveL]] as const) {
        if (kk <= 0 || !glove || !piv.parent) continue;
        const rest = hang.current.get(piv.name);
        if (!rest) continue;
        const tl = piv.parent.worldToLocal(new THREE.Vector3(...act.target)).sub(piv.position).normalize();
        // hook outward + up a little so the punch reads from the camera behind Trippy
        const side = new THREE.Vector3(0, 1, 0).cross(tl).normalize().multiplyScalar(piv.name === "ShoulderR" ? -1 : 1);
        tl.addScaledVector(side, 0.55).addScaledVector(new THREE.Vector3(0, 1, 0), 0.25).normalize();
        const q = new THREE.Quaternion().setFromUnitVectors(rest, tl);
        piv.quaternion.slerp(q, Math.min(1, kk * 1.05));
        // cartoon thrust: the whole arm shoots out along the punch line
        piv.position.copy(base.current.get(piv.name)!).addScaledVector(tl, 0.45 * kk);
      }
    }
    // melee step-in so the glove actually reaches the foe, then step back
    let dash = 0;
    const dw = act ? TRIPPY_DASH[act.clip] : undefined;
    if (act?.target && dw && t >= 0) {
      const dIn = smooth01((t - dw[0]) / (dw[1] - dw[0]));
      const dOut = smooth01((t - dw[2]) / (dw[3] - dw[2]));
      const frac = dIn * (1 - dOut);
      if (frac > 0) dash = Math.max(0, Math.hypot(act.target[0] - wp.x, act.target[2] - wp.z) - TRIPPY_REACH) * frac;
    }
    // arms counter-swing the legs while walking
    if (gs.amp > 0.02 && !(kR > 0 || kL > 0) && up === 0) {
      pivR.rotation.x += 0.7 * theta;
      pivL.rotation.x -= 0.7 * theta;
    }
    // body: lean back on wind-up, lunge on the hit; Pound hops then crouches.
    // The pitch runs through an under-damped spring: overlap + settle.
    const k = Math.max(kR, kL);
    const sp = springs.current;
    const pitchWant = 0.32 * k - 0.1 * wind - 0.12 * up + (lift < 0 ? -0.5 * lift : 0);
    const pitch = dtc > 0 ? springTo(sp.pitch, pitchWant, dtc, 260, 17) : (sp.pitch.x = pitchWant);
    const bodyZ = dash + 0.3 * k - 0.1 * wind;
    const bodyY = 0.25 * up + (lift < 0 ? 0.25 * lift : 0) - gaitDrop;
    g.position.set(0, bodyY, bodyZ);
    g.rotation.set(pitch, 0, 0);
    // --- secondary motion ---
    const busy = !!(act && len !== undefined && t >= 0 && t < len);
    sp.idleW += ((busy || gs.amp > 0.05 ? 0 : 1) - sp.idleW) * Math.min(1, dtc * 4);
    const moveW = Math.min(1, gs.amp / 0.3);
    const now = sim.clock + 3.1;
    const br = Math.sin((now * 2 * Math.PI) / 2.9);
    chest.position.y = (chest.userData.y0 ??= chest.position.y) + 0.012 * br * (0.4 + 0.6 * sp.idleW);
    chest.scale.set(1 + 0.012 * br * sp.idleW, 1, 1 + 0.012 * br * sp.idleW);
    // chest twists against the legs (the swinging-forward arm's shoulder leads)
    const twist = -sideL * 0.5 * theta * moveW * (busy ? 0.3 : 1);
    chest.rotation.set(0, twist, 0.035 * Math.sin((now * 2 * Math.PI) / 4.7) * sp.idleW);
    // head + antennae lag the body: springs follow its height and reach
    const hy = springTo(sp.y, bodyY, dtc);
    const hz = springTo(sp.z, bodyZ + gs.v * 0.05, dtc, 90, 11);
    const lagY = THREE.MathUtils.clamp(hy - bodyY, -0.06, 0.06);
    const lagZ = THREE.MathUtils.clamp(hz - bodyZ - gs.v * 0.05, -0.25, 0.25);
    head.rotation.set(THREE.MathUtils.clamp(-lagY * 2.5 - lagZ * 0.6, -0.2, 0.2) + 0.03 * br * sp.idleW, -twist * 0.6, 0);
    for (const [i, a] of ants.entries()) {
      a.rotation.set(
        THREE.MathUtils.clamp(-lagY * 7 - lagZ * 2.2, -0.5, 0.5) + 0.05 * Math.sin(now * 3.3 + i),
        0,
        (i ? -1 : 1) * 0.04 * Math.sin(now * 2.1 + i * 1.3),
      );
    }
  });
  return (
    <group ref={body}>
      <primitive object={model} scale={TRIPPY_SCALE} />
    </group>
  );
}

// ---------------------------------------------------------------------------
// Skinned Trippy (public/models/trippy_v2.glb, Tripo -> custom rig, 37 joints,
// no clips). Every frame the skeleton is reset to its rest (A-pose) and posed
// procedurally with the same timings as the rigid version above: distance-
// driven gait with planted feet (two-bone IK on UpLeg/Leg, flat Foot), guard /
// punches / Ground Pound on the Arm/ForeArm chains, breathing on Spine/Spine2,
// spring lag on the antennae, abdomen and scarf bow, a mandible twitch on hits,
// and a flinch + knockback when Trippy takes a hit. Fx anchor on the hand bones.
// Model: faces +Z, feet at y=0, 1.83m to the antenna tips, drawn at scale 1.
const TRIPPY_SKINNED = true;
const TRIPPY_V2_REACH = 1.2;
// reactions cued by the store on the party member (Hit / Dodge / Down)
const TRIPPY_REACT_LEN: Record<string, number> = { Hit: 0.62, Dodge: 0.75, Down: 1.6 };
// Head/scarf are welded in the mesh: big head turns tear the knit visually
const TRIPPY_HEAD_YAW = THREE.MathUtils.degToRad(35);
const TRIPPY_NECK_YAW = THREE.MathUtils.degToRad(10);
// The bind pose tucks the face down into the collar. Look up on the head
// only (the scarf is a sibling under the neck, so it stays put), then shrink
// and tip that collar down onto the neck.
const TRIPPY_HEAD_LIFT = -0.85;
const TRIPPY_NECK_LIFT = -0.35;
const TRIPPY_SCARF_PITCH = 0.45;
const TRIPPY_SCARF_DROP = -0.06;
// knit (scarf + cuffs) at the 8.3m battle camera read deep purple: lift it
const TRIPPY_KNIT_GAIN: [number, number, number] = [1.24, 1.2, 1.3];
const TRIPPY_KNIT_GLOW: [number, number, number] = [0.045, 0.012, 0.07];

type TrippyLeg = {
  up: THREE.Object3D;
  knee: THREE.Object3D;
  foot: THREE.Object3D;
  a0: THREE.Vector3; // rest ankle (model space)
  h0: THREE.Vector3; // rest hip (model space)
  footQ: THREE.Quaternion; // rest foot orientation (model space)
  len: number; // rest hip-ankle distance
};
type TrippyArm = { sh: THREE.Object3D; a: THREE.Object3D; f: THREE.Object3D; h: THREE.Object3D; glove: THREE.Vector3; side: number };

const cuffGeoCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
/** Knit faces skinned mostly to the hands/forearms (the cuffs) get their own
 *  material group, so the cuff shader can clean the baked dark specks. Knit
 *  faces skinned to the abdomen (135 tris on its underside, a segmentation
 *  leak in the Tripo export: the reference has no purple there) go to a third
 *  group drawn in the body's black gloss. */
function splitCuffs(mesh: THREE.SkinnedMesh, cuffJoints: Set<number>, abdomenJoints: Set<number>) {
  const src = mesh.geometry as THREE.BufferGeometry;
  const hit = cuffGeoCache.get(src);
  if (hit) return hit;
  const g = src.clone();
  const idx = g.index;
  const si = g.attributes.skinIndex;
  const sw = g.attributes.skinWeight;
  if (!idx || !si || !sw) {
    cuffGeoCache.set(src, g);
    return g;
  }
  const isCuff = (v: number) => {
    let w = 0;
    for (let k = 0; k < 4; k++) if (cuffJoints.has(si.getComponent(v, k))) w += sw.getComponent(v, k);
    return w > 0.5;
  };
  const isAbdomen = (v: number) => {
    let w = 0;
    for (let k = 0; k < 4; k++) if (abdomenJoints.has(si.getComponent(v, k))) w += sw.getComponent(v, k);
    return w > 0.5;
  };
  const rest: number[] = [];
  const cuff: number[] = [];
  const belly: number[] = [];
  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t);
    const b = idx.getX(t + 1);
    const c = idx.getX(t + 2);
    if ((isAbdomen(a) ? 1 : 0) + (isAbdomen(b) ? 1 : 0) + (isAbdomen(c) ? 1 : 0) >= 2) belly.push(a, b, c);
    else ((isCuff(a) ? 1 : 0) + (isCuff(b) ? 1 : 0) + (isCuff(c) ? 1 : 0) >= 2 ? cuff : rest).push(a, b, c);
  }
  g.setIndex([...rest, ...cuff, ...belly]);
  g.clearGroups();
  g.addGroup(0, rest.length, 0);
  g.addGroup(rest.length, cuff.length, 1);
  g.addGroup(rest.length + cuff.length, belly.length, 2);
  cuffGeoCache.set(src, g);
  return g;
}

/** Cuff material: the knit with near-black texels (Tripo's baked specks on
 *  the left cuff) pulled to the knit's median purple. */
function cuffMaterial(knit: THREE.MeshStandardMaterial) {
  const m = knit.clone();
  m.name = "Trippy_Cuff";
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      float cuffPk = max(max(diffuseColor.r, diffuseColor.g), diffuseColor.b);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.11, 0.013, 0.32), smoothstep(0.07, 0.025, cuffPk));`,
    );
  };
  m.customProgramCacheKey = () => "trippy-cuff-clean";
  return m;
}

/** Untextured black gloss matching Trippy_Body's black (for knit faces that
 *  belong to the body; the body texture's UVs don't cover them). */
function trippyBlackGloss() {
  return new THREE.MeshStandardMaterial({ name: "Trippy_BlackGloss", color: "#0b0b0d", roughness: 0.28, metalness: 0 });
}

/** The collar is a knit torus skinned to Scarf, plus a lip of knit skinned to
 *  the head that sits over the eyes. Bone scale does not move it (the skin
 *  already bakes that), so the bind-pose verts are pulled down onto the neck. */
function shrinkCollar(mesh: THREE.SkinnedMesh) {
  const g = mesh.geometry;
  if (g.userData.collarShrunk) return;
  const scarf = mesh.skeleton.bones.findIndex((b) => b.name === "Scarf");
  const head = mesh.skeleton.bones.findIndex((b) => b.name === "Head");
  const pos = g.attributes.position;
  const si = g.attributes.skinIndex;
  const sw = g.attributes.skinWeight;
  if (scarf < 0 || !pos || !si || !sw) return;
  mesh.updateWorldMatrix(true, false);
  const origin = mesh.skeleton.bones[scarf].getWorldPosition(new THREE.Vector3());
  mesh.worldToLocal(origin);
  if (origin.y < 0.7 || origin.y > 1.8) return;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    let ws = 0;
    let wh = 0;
    for (let k = 0; k < 4; k++) {
      const j = si.getComponent(i, k);
      const w = sw.getComponent(i, k);
      if (j === scarf) ws += w;
      else if (j === head) wh += w;
    }
    if (ws > 0.35) {
      v.fromBufferAttribute(pos as THREE.BufferAttribute, i);
      v.sub(origin).multiplyScalar(0.22).add(origin);
      v.y -= 0.06;
      pos.setXYZ(i, v.x, v.y, v.z);
    } else if (wh > 0.35) {
      v.fromBufferAttribute(pos as THREE.BufferAttribute, i);
      if (v.y > origin.y - 0.2) {
        v.y = origin.y - 0.08;
        pos.setXYZ(i, v.x, v.y, v.z);
      }
    }
  }
  pos.needsUpdate = true;
  g.userData.collarShrunk = true;
  g.computeVertexNormals();
}

function buildTrippyRig(src: THREE.Object3D) {
  const model = cloneSkeleton(src) as THREE.Group;
  model.updateMatrixWorld(true);
  const bone = (n: string) => model.getObjectByName(n) ?? null;
  const skinned: THREE.SkinnedMesh[] = [];
  model.traverse((o) => {
    if (!(o instanceof THREE.SkinnedMesh)) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
    skinned.push(o);
  });
  for (const o of skinned) {
    const base = cloneMaterial(o.material as THREE.MeshStandardMaterial);
    if (/knit/i.test(base.name)) {
      base.color.setRGB(...TRIPPY_KNIT_GAIN);
      base.emissive.setRGB(...TRIPPY_KNIT_GLOW);
      const joints = new Set<number>();
      const belly = new Set<number>();
      o.skeleton.bones.forEach((b, i) => {
        if (/^(Left|Right)(Hand|ForeArm)$/.test(b.name)) joints.add(i);
        if (/^Abdomen/.test(b.name)) belly.add(i);
      });
      o.geometry = splitCuffs(o, joints, belly);
      shrinkCollar(o);
      o.material = [base, cuffMaterial(base), trippyBlackGloss()];
    } else o.material = base;
  }
  // rest pose (no clips: the bind pose is the A-pose)
  const bones: { b: THREE.Object3D; q: THREE.Quaternion; p: THREE.Vector3 }[] = [];
  model.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.push({ b: o, q: o.quaternion.clone(), p: o.position.clone() });
  });
  const wp = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
  const legs: TrippyLeg[] = [];
  for (const n of ["Left", "Right"]) {
    const up = bone(`${n}UpLeg`);
    const knee = bone(`${n}Leg`);
    const foot = bone(`${n}Foot`);
    if (!up || !knee || !foot) continue;
    legs.push({ up, knee, foot, a0: wp(foot), h0: wp(up), footQ: foot.getWorldQuaternion(new THREE.Quaternion()), len: wp(up).distanceTo(wp(foot)) });
  }
  // glove centre per hand (hand-bone space), from the vertices skinned to it
  const glove = (hand: THREE.Object3D) => {
    const c = new THREE.Vector3();
    let n = 0;
    const v = new THREE.Vector3();
    for (const o of skinned) {
      const ji = o.skeleton.bones.indexOf(hand as THREE.Bone);
      const si = o.geometry.attributes.skinIndex;
      const sw = o.geometry.attributes.skinWeight;
      if (ji < 0 || !si || !sw) continue;
      for (let i = 0; i < si.count; i++) {
        let w = 0;
        for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === ji) w += sw.getComponent(i, k);
        if (w < 0.6) continue;
        o.getVertexPosition(i, v);
        c.add(o.localToWorld(v));
        n++;
      }
    }
    if (!n) return new THREE.Vector3(0, 0.08, 0);
    return hand.worldToLocal(c.divideScalar(n));
  };
  const arms: TrippyArm[] = [];
  for (const n of ["Right", "Left"]) {
    const sh = bone(`${n}Shoulder`);
    const a = bone(`${n}Arm`);
    const f = bone(`${n}ForeArm`);
    const h = bone(`${n}Hand`);
    if (!sh || !a || !f || !h) continue;
    arms.push({ sh, a, f, h, glove: glove(h), side: Math.sign(wp(a).x) || (n === "Left" ? 1 : -1) });
  }
  const chain = (p: string) => [1, 2, 3, 4].map((i) => bone(`${p}${i}`)).filter((b): b is THREE.Object3D => !!b);
  // additive glow on each glove for the charged punch (attached to the hand bone)
  const glows = arms.map((arm) => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.13, 16, 12),
      new THREE.MeshBasicMaterial({ color: "#ffd166", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
    );
    m.name = "GloveGlow";
    m.position.copy(arm.glove);
    m.visible = false;
    m.renderOrder = 2;
    m.userData.noFade = true;
    arm.h.add(m);
    return m;
  });
  return {
    model,
    bones,
    legs,
    arms,
    glows,
    hips: bone("Hips"),
    spine: bone("Spine"),
    spine1: bone("Spine1"),
    spine2: bone("Spine2"),
    neck: bone("Neck"),
    head: bone("Head"),
    mandible: bone("Mandible"),
    abdomen: bone("Abdomen"),
    abdomenTip: bone("AbdomenTip"),
    scarf: bone("Scarf"),
    bow: [bone("ScarfBow1"), bone("ScarfBow2")].filter((b): b is THREE.Object3D => !!b),
    antL: chain("AntennaL"),
    antR: chain("AntennaR"),
  };
}

/** Two-bone IK. `end` reaches toward `target`; the bend stays on `pole` so the elbow cannot flip through the joint. */
function solveTwoBone(root: THREE.Object3D, mid: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3) {
  root.updateMatrixWorld(true);
  const H = root.getWorldPosition(new THREE.Vector3());
  const K = mid.getWorldPosition(new THREE.Vector3());
  const A = end.getWorldPosition(new THREE.Vector3());
  const l1 = H.distanceTo(K);
  const l2 = K.distanceTo(A);
  const ax = target.clone().sub(H);
  if (ax.lengthSq() < 1e-8 || l1 < 1e-4 || l2 < 1e-4) return;
  const d = THREE.MathUtils.clamp(ax.length(), Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
  ax.normalize();
  const p = pole.clone().addScaledVector(ax, -pole.dot(ax));
  if (p.lengthSq() < 1e-8) return;
  p.normalize();
  const u = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const v = Math.sqrt(Math.max(0, l1 * l1 - u * u));
  const K2 = H.clone().addScaledVector(ax, u).addScaledVector(p, v);
  const A2 = H.clone().addScaledVector(ax, d);
  const fromK = K.clone().sub(H).normalize();
  const toK = K2.clone().sub(H).normalize();
  rotateWorld(root, new THREE.Quaternion().setFromUnitVectors(fromK, toK));
  const K1 = mid.getWorldPosition(new THREE.Vector3());
  const A1 = end.getWorldPosition(new THREE.Vector3());
  const fromA = A1.clone().sub(K1);
  const toA = A2.clone().sub(K1);
  if (fromA.lengthSq() < 1e-8 || toA.lengthSq() < 1e-8) return;
  rotateWorld(mid, new THREE.Quaternion().setFromUnitVectors(fromA.normalize(), toA.normalize()));
}

function TrippySkinned() {
  const gltf = useModel(TRIPPY_V2_URL);
  const rig = useMemo(() => buildTrippyRig(gltf.scene), [gltf.scene]);
  const body = useRef<THREE.Group>(null);
  const fired = useRef<Set<string>>(new Set());
  const gait = useRef({ phase: 0, amp: 0, v: 0, clock: -1, x: 0, z: 0, drop: 0 });
  const springs = useRef({ y: { x: 0, v: 0 }, z: { x: 0, v: 0 }, pitch: { x: 0, v: 0 }, abd: { x: 0, v: 0 }, idleW: 1, guardW: 0 });
  useFrame(() => {
    const g = body.current;
    const { model } = rig;
    if (!g) return;
    const act = sim.act.trippy;
    const st = useGame.getState();
    // --- reset to rest ---
    for (const x of rig.bones) {
      x.b.quaternion.copy(x.q);
      x.b.position.copy(x.p);
    }
    // The sculpt's thorax sits pitched onto its front legs. Take that lean
    // out of the chest so idle and the walk stay upright. Local +X pitches
    // the head forward, so this is a backward correction on the spine only
    // (the abdomen bulb stays where it was modeled).
    if (rig.spine) {
      rig.spine.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.42));
      rig.spine.updateMatrixWorld(true);
    }
    // --- gait (same distance-driven phase as the rigid Trippy) ---
    const gs = gait.current;
    const wpos = (g.parent ?? g).getWorldPosition(new THREE.Vector3());
    const dtc = gs.clock < 0 ? 0 : Math.max(0, sim.clock - gs.clock);
    let moved = gs.clock < 0 ? 0 : Math.hypot(wpos.x - gs.x, wpos.z - gs.z);
    if (moved > 0.6) moved = 0;
    gs.clock = sim.clock;
    gs.x = wpos.x;
    gs.z = wpos.z;
    if (dtc > 0) gs.v += (moved / dtc - gs.v) * Math.min(1, dtc * 12);
    const stepWant = Math.min(1, gs.v / 1.0) * Math.min(0.78, 0.3 + 0.07 * gs.v);
    gs.amp += (stepWant - gs.amp) * Math.min(1, dtc * 8);
    const step = gs.amp;
    if (step > 0.02) gs.phase = (gs.phase + moved / (2 * step)) % 1;
    const legAt = (ph: number) => {
      const p = ((ph % 1) + 1) % 1;
      if (p < 0.5) return { z: step / 2 - step * (p / 0.5), lift: 0, stance: true, u: 0 };
      const u = (p - 0.5) / 0.5;
      const u2 = u * u;
      const u3 = u2 * u;
      const z = (-step / 2) * (2 * u3 - 3 * u2 + 1) - step * (u3 - 2 * u2 + u) + (step / 2) * (3 * u2 - 2 * u3) - step * (u3 - u2);
      return { z, lift: Math.sin(Math.PI * u), stance: false, u };
    };
    const feet = [legAt(gs.phase + 0.5), legAt(gs.phase)]; // [Left, Right]
    // --- action timing (identical keys to the rigid version) ---
    let kR = 0;
    let kL = 0;
    let wind = 0;
    let lift = 0;
    let glow = 0;
    let react = 0; // Hit flinch envelope
    let dodge = 0;
    let down = 0;
    let twitch = 0; // mandible
    const len = act ? (TRIPPY_LEN[act.clip] ?? TRIPPY_REACT_LEN[act.clip]) : undefined;
    const t = act ? sim.clock - act.start / 1000 : -1;
    const busy = !!(act && len !== undefined && t >= 0 && t < len);
    const handPos = (i: number) => {
      const arm = rig.arms[i];
      return arm ? arm.h.localToWorld(arm.glove.clone()) : null;
    };
    const hit = (key: string, hand: number, color: string, ring: string, size = 1) => {
      if (!act || fired.current.has(`${act.seq}:${key}`)) return;
      fired.current.add(`${act.seq}:${key}`);
      const p = handPos(hand);
      if (p) spawnFx({ kind: "flash", at: sim.clock, dur: 0.12, pos: [p.x, p.y, p.z], color: "#fff4fb", size: 0.13 * size });
      if (p) spawnFx({ kind: "ring", at: sim.clock, dur: 0.16, pos: [p.x, p.y, p.z], color: ring, size: 0.12 * size });
      if (act.target) {
        spawnFx({ kind: "flash", at: sim.clock + 0.05, dur: 0.18, pos: act.target, color, size: 0.24 * size });
        spawnFx({ kind: "ring", at: sim.clock + 0.05, dur: 0.26, pos: act.target, color: ring, size: 0.42 * size });
        spawnHit(sim.clock + 0.05, act.target, { color, power: size, from: [wpos.x, wpos.y, wpos.z] });
      }
    };
    if (act && busy) {
      if (act.clip === "Punch" || act.clip === "GlowPunch") {
        const at = act.clip === "GlowPunch" ? 0.42 : 0.3;
        const j = jab(t, at);
        kR = j.k;
        wind = j.wind;
        if (act.clip === "GlowPunch") glow = Math.min(1, t / 0.35) * (t < at + 0.3 ? 1 : Math.max(0, 1 - (t - at - 0.3) / 0.15));
        if (t >= at + 0.1) hit("r", 0, act.clip === "GlowPunch" ? "#fff0a8" : "#ffd1f4", act.clip === "GlowPunch" ? "#ffcf3f" : "#ff4fd8", act.clip === "GlowPunch" ? 1.4 : 1);
      } else if (act.clip === "Punch2") {
        const a = jab(t, 0.3);
        const b = jab(t, 0.62);
        kR = a.k;
        kL = b.k;
        wind = Math.max(a.wind, b.wind) * 0.7;
        if (t >= 0.4) hit("r", 0, "#ffd1f4", "#ff4fd8");
        if (t >= 0.72) hit("l", 1, "#ffd1f4", "#c04bff");
      } else if (act.clip === "Pound") {
        if (t < 0.4) lift = Math.sin((t / 0.4) * Math.PI * 0.5);
        else if (t < 0.52) lift = 1 - 1.3 * ((t - 0.4) / 0.12);
        else lift = -0.3 * Math.max(0, 1 - (t - 0.52) / 0.38);
        if (t >= 0.52 && !fired.current.has(`${act.seq}:pound`)) {
          fired.current.add(`${act.seq}:pound`);
          const p = g.getWorldPosition(new THREE.Vector3());
          spawnFx({ kind: "ring", at: sim.clock, dur: 0.45, pos: [p.x, 0.06, p.z], color: "#ff9a3c", size: 1.4, flat: true });
          spawnFx({ kind: "ring", at: sim.clock + 0.12, dur: 0.5, pos: [sim.arenaX, 0.06, sim.arenaZ - 2.2], color: "#ff6a3c", size: 2.2, flat: true });
          spawnFx({ kind: "flash", at: sim.clock + 0.12, dur: 0.2, pos: [sim.arenaX, 0.5, sim.arenaZ - 2.2], color: "#ffd2a0", size: 0.18 });
          for (const f of st.fighters) {
            if (f.side !== "enemy" || f.vigor <= 0) continue;
            const fp = arenaPoint(st.fighters, f.id);
            if (fp) spawnHit(sim.clock + 0.12, [fp[0], 0.35, fp[2]], { color: "#ffb36b", power: 1.1, radius: 0.6, from: [p.x, 0, p.z] });
          }
        }
      } else if (act.clip === "Hit") {
        react = t < 0.05 ? t / 0.05 : Math.exp(-(t - 0.05) * 6);
        twitch = react;
      } else if (act.clip === "Dodge") {
        dodge = Math.sin(Math.PI * Math.min(1, t / 0.75));
      } else if (act.clip === "Down") {
        down = smooth01(t / 0.5);
        twitch = Math.exp(-t * 4);
      }
      if ((act.clip === "Punch" || act.clip === "GlowPunch" || act.clip === "Punch2") && t > 0.3) twitch = Math.max(twitch, 0.5 * Math.exp(-(t - 0.4) * 9) * (t > 0.4 ? 1 : 0));
    }
    // knocked out: stay slumped after the Down cue ends
    if (st.phase !== "title" && st.party.trippy && st.party.trippy.vigor <= 0) down = Math.max(down, act?.clip === "Down" && busy ? down : 1);
    // melee step-in toward the target, then back
    let dash = 0;
    const dw = act ? TRIPPY_DASH[act.clip] : undefined;
    if (act?.target && dw && t >= 0) {
      const frac = smooth01((t - dw[0]) / (dw[1] - dw[0])) * (1 - smooth01((t - dw[2]) / (dw[3] - dw[2])));
      if (frac > 0) dash = Math.max(0, Math.hypot(act.target[0] - wpos.x, act.target[2] - wpos.z) - TRIPPY_V2_REACH) * frac;
    }
    const up = Math.max(0, lift);
    const k = Math.max(kR, kL);
    const sp = springs.current;
    const fighting = st.fighters.length > 0 && FIGHT_PHASES.has(st.phase);
    sp.guardW += ((fighting ? 1 : 0) - sp.guardW) * Math.min(1, dtc * 6);
    // body: lean back on wind-up, lunge on the hit, hop/crouch for Pound,
    // rock back + knock back on a hit taken, sidestep for a dodge
    const pitchWant = 0.32 * k - 0.1 * wind - 0.12 * up + (lift < 0 ? -0.5 * lift : 0) - 0.38 * react + 0.35 * down;
    const pitch = dtc > 0 ? springTo(sp.pitch, pitchWant, dtc, 260, 17) : (sp.pitch.x = pitchWant);
    const bodyZ = dash + 0.25 * k - 0.1 * wind - 0.32 * react;
    const bodyY = 0.25 * up + (lift < 0 ? 0.25 * lift : 0) + 0.12 * dodge - 0.3 * down;
    g.position.set(0.55 * dodge, Math.max(-0.3, bodyY > 0 ? bodyY : 0), bodyZ);
    g.rotation.set(0, 0, -0.15 * dodge);
    g.updateWorldMatrix(true, false);
    model.updateMatrixWorld(true);
    const mq = model.getWorldQuaternion(new THREE.Quaternion());
    const toW = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(mq);
    const leftAx = toW(1, 0, 0); // rotation about +X (model left) by +a leans forward
    const fwdW = toW(0, 0, 1);
    // --- legs: hips drop so the stance leg never over-extends, then IK ---
    const crouch = (bodyY < 0 ? -bodyY : 0) + 0.035 * sp.guardW;
    let need = 0;
    rig.legs.forEach((L, i) => {
      const f = feet[i];
      if (!f.stance) return;
      const dx = L.a0.x - L.h0.x;
      const dz = f.z + L.a0.z - L.h0.z;
      const vert = Math.sqrt(Math.max(0, L.len * L.len * 0.995 - dx * dx - dz * dz));
      need = Math.max(need, L.h0.y - L.a0.y - vert);
    });
    gs.drop += ((step > 0.02 ? need : 0) - gs.drop) * Math.min(1, dtc * 20);
    if (rig.hips) {
      rig.hips.position.y -= gs.drop + crouch;
      rig.hips.updateMatrixWorld(true);
    }
    rig.legs.forEach((L, i) => {
      const f = feet[i];
      const liftH = Math.min(0.09, step * 0.16);
      const target = model.localToWorld(new THREE.Vector3(L.a0.x, L.a0.y + liftH * f.lift, L.a0.z + f.z));
      const H = L.up.getWorldPosition(new THREE.Vector3());
      const K = L.knee.getWorldPosition(new THREE.Vector3());
      const A = L.foot.getWorldPosition(new THREE.Vector3());
      const l1 = H.distanceTo(K);
      const l2 = K.distanceTo(A);
      const ax = target.clone().sub(H);
      const d = THREE.MathUtils.clamp(ax.length(), Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
      ax.normalize();
      // knee bends forward (model +Z), whatever the rest pose's slight bend
      const pole = fwdW.clone().addScaledVector(ax, -fwdW.dot(ax));
      if (pole.lengthSq() < 1e-6) return;
      pole.normalize();
      const u = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
      const v = Math.sqrt(Math.max(0, l1 * l1 - u * u));
      const K2 = H.clone().addScaledVector(ax, u).addScaledVector(pole, v);
      const A2 = H.clone().addScaledVector(ax, d);
      rotateWorld(L.up, new THREE.Quaternion().setFromUnitVectors(K.clone().sub(H).normalize(), K2.clone().sub(H).normalize()));
      const K1 = L.knee.getWorldPosition(new THREE.Vector3());
      const A1 = L.foot.getWorldPosition(new THREE.Vector3());
      rotateWorld(L.knee, new THREE.Quaternion().setFromUnitVectors(A1.clone().sub(K1).normalize(), A2.clone().sub(K1).normalize()));
      // flat foot; toes dip on lift-off and rise before touch-down
      const roll = f.stance ? 0 : 0.35 * Math.sin(Math.PI * f.u) * (f.u < 0.5 ? 1 : -0.6);
      setWorldQuat(L.foot, new THREE.Quaternion().setFromAxisAngle(leftAx, roll).multiply(mq.clone().multiply(L.footQ)));
    });
    // --- torso: lean (spring), walk twist, breathing, idle sway ---
    const moveW = Math.min(1, gs.amp / 0.3);
    sp.idleW += ((busy || gs.amp > 0.05 ? 0 : 1) - sp.idleW) * Math.min(1, dtc * 4);
    const now = sim.clock + 3.1;
    const br = Math.sin((now * 2 * Math.PI) / 2.9);
    const theta = feet[1].z; // right foot fore/aft (m)
    const twist = THREE.MathUtils.clamp(-1.1 * theta * moveW * (busy ? 0.3 : 1), -0.3, 0.3);
    if (rig.spine) rotateWorld(rig.spine, new THREE.Quaternion().setFromAxisAngle(leftAx, pitch * 0.6));
    if (rig.spine1) {
      rotateWorld(rig.spine1, new THREE.Quaternion().setFromAxisAngle(UP, twist).multiply(new THREE.Quaternion().setFromAxisAngle(leftAx, pitch * 0.4)));
      rotateWorld(rig.spine1, new THREE.Quaternion().setFromAxisAngle(fwdW, 0.035 * Math.sin((now * 2 * Math.PI) / 4.7) * sp.idleW));
    }
    if (rig.spine2) rotateWorld(rig.spine2, new THREE.Quaternion().setFromAxisAngle(leftAx, -0.035 * br * (0.4 + 0.6 * sp.idleW)));
    // --- arms ---
    // Fists are placed, then the elbow is solved onto a down-and-out pole.
    // Aiming each bone on its own (shortest arc) rolled one forearm backwards
    // in the guard and spun it again on the punch.
    const target = act?.target ? new THREE.Vector3(...act.target) : null;
    rig.arms.forEach((arm, i) => {
      const s = arm.side;
      const kk = i === 0 ? kR : kL;
      const gw = sp.guardW;
      const out = leftAx.clone().multiplyScalar(s);
      const sw = (i === 0 ? -1 : 1) * 0.22 * theta * moveW * (busy ? 0 : 1);
      const handOff = new THREE.Vector3().addScaledVector(out, 0.18).addScaledVector(UP, -0.42).addScaledVector(fwdW, 0.05 + sw);
      const guard = new THREE.Vector3()
        .addScaledVector(out, 0.22)
        .addScaledVector(UP, -0.2)
        .addScaledVector(fwdW, 0.26 + sw)
        .addScaledVector(fwdW, -0.1 * wind)
        .addScaledVector(UP, 0.1 * react);
      handOff.lerp(guard, gw);
      if (up > 0 || lift < 0) {
        const ov = new THREE.Vector3().addScaledVector(out, 0.1).addScaledVector(UP, 0.55).addScaledVector(fwdW, 0.05);
        const slam = new THREE.Vector3().addScaledVector(out, 0.12).addScaledVector(UP, -0.18).addScaledVector(fwdW, 0.36);
        handOff.lerp(lift < 0 ? slam : ov, lift < 0 ? Math.min(1, -lift / 0.3) : up);
      }
      if (target && kk > 0) {
        const shp = arm.a.getWorldPosition(new THREE.Vector3());
        const tl = target.clone().sub(shp);
        if (tl.lengthSq() > 1e-6) {
          tl.normalize().addScaledVector(out, 0.22).addScaledVector(UP, 0.1).normalize();
          const par = arm.sh.parent;
          if (par) {
            const a = par.worldToLocal(shp.clone());
            arm.sh.position.add(par.worldToLocal(shp.clone().addScaledVector(tl, 0.07 * kk)).sub(a));
            arm.sh.updateMatrixWorld(true);
          }
          const S0 = arm.a.getWorldPosition(new THREE.Vector3());
          const reach = S0.distanceTo(arm.f.getWorldPosition(new THREE.Vector3())) + arm.f.getWorldPosition(new THREE.Vector3()).distanceTo(arm.h.getWorldPosition(new THREE.Vector3()));
          handOff.lerp(tl.multiplyScalar(reach * 0.9), Math.min(1, kk));
        }
      }
      const S = arm.a.getWorldPosition(new THREE.Vector3());
      const pole = new THREE.Vector3().addScaledVector(out, 1).addScaledVector(UP, -1.05).addScaledVector(fwdW, -0.2);
      solveTwoBone(arm.a, arm.f, arm.h, S.add(handOff), pole);
    });
    // charged-punch glow on the gloves
    rig.glows.forEach((m, i) => {
      const gl = i === 0 ? glow : 0;
      m.visible = gl > 0.01;
      (m.material as THREE.MeshBasicMaterial).opacity = 0.55 * gl;
      m.scale.setScalar(0.8 + 0.5 * gl + 0.08 * Math.sin(sim.clock * 40));
    });
    // --- head/neck: spring lag + capped yaw (welded scarf) ---
    const hy = springTo(sp.y, bodyY, dtc);
    const hz = springTo(sp.z, bodyZ + gs.v * 0.05, dtc, 90, 11);
    const lagY = THREE.MathUtils.clamp(hy - bodyY, -0.06, 0.06);
    const lagZ = THREE.MathUtils.clamp(hz - bodyZ - gs.v * 0.05, -0.25, 0.25);
    let yaw = -twist * 0.9;
    if (target && busy && act && TRIPPY_LEN[act.clip] !== undefined) {
      const hp = (rig.head ?? model).getWorldPosition(new THREE.Vector3());
      const want = Math.atan2(target.x - hp.x, target.z - hp.z);
      const facing = Math.atan2(fwdW.x, fwdW.z);
      yaw += Math.atan2(Math.sin(want - facing), Math.cos(want - facing));
    }
    const neckYaw = THREE.MathUtils.clamp(yaw * 0.25, -TRIPPY_NECK_YAW, TRIPPY_NECK_YAW);
    const headYaw = THREE.MathUtils.clamp(yaw - neckYaw, -TRIPPY_HEAD_YAW, TRIPPY_HEAD_YAW);
    const headPitch = THREE.MathUtils.clamp(-lagY * 2.5 - lagZ * 0.6, -0.2, 0.2) + 0.03 * br * sp.idleW - 0.25 * react - pitch * 0.5 + TRIPPY_HEAD_LIFT;
    // Local +X pitches the face down (same axis as the spine correction).
    // A negative lift looks up. Done in bone space so it can't be cancelled
    // by a stale world matrix.
    if (rig.neck) {
      rig.neck.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), neckYaw));
      rig.neck.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), TRIPPY_NECK_LIFT));
      rig.neck.updateMatrixWorld(true);
    }
    if (rig.head) {
      rig.head.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), headYaw));
      rig.head.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), headPitch));
      rig.head.updateMatrixWorld(true);
    }
    // mandible: twitch (fast flutter) on hits landed / taken, slow idle chew
    if (rig.mandible) {
      const m = 0.22 * twitch * Math.sin(sim.clock * 55) + 0.03 * Math.sin(now * 1.3) * sp.idleW;
      rotateWorld(rig.mandible, new THREE.Quaternion().setFromAxisAngle(leftAx, m));
    }
    // antennae: lag the head's height/reach, more toward the tips, plus wiggle
    const antLag = THREE.MathUtils.clamp(-lagY * 6 - lagZ * 2, -0.45, 0.45) - 0.5 * react;
    for (const [ci, ch] of [rig.antL, rig.antR].entries()) {
      ch.forEach((b, i) => {
        const w = 0.22 + 0.26 * i;
        const a = antLag * w + 0.05 * (1 + 0.5 * i) * Math.sin(now * 3.3 + ci * 1.1 - i * 0.6);
        const roll = (ci ? -1 : 1) * 0.04 * (1 + 0.4 * i) * Math.sin(now * 2.1 + ci * 1.3 - i * 0.5);
        rotateWorld(b, new THREE.Quaternion().setFromAxisAngle(leftAx, a).multiply(new THREE.Quaternion().setFromAxisAngle(fwdW, roll)));
      });
    }
    // abdomen: heavy spring that swings against the body's motion + breathing
    const abd = dtc > 0 ? springTo(sp.abd, -lagZ * 1.4 + lagY * 3 + 0.25 * react - 0.15 * k, dtc, 70, 7) : 0;
    if (rig.abdomen) rotateWorld(rig.abdomen, new THREE.Quaternion().setFromAxisAngle(leftAx, THREE.MathUtils.clamp(abd, -0.35, 0.35) + 0.02 * br));
    if (rig.abdomenTip) rotateWorld(rig.abdomenTip, new THREE.Quaternion().setFromAxisAngle(leftAx, THREE.MathUtils.clamp(abd * 0.6, -0.25, 0.25)));
    // scarf bow: sway with the walk and flick on hits
    rig.bow.forEach((b, i) => {
      const a = (0.06 + 0.05 * i) * Math.sin(now * 2.4 - i * 0.7) * (0.5 + moveW) - lagZ * (0.6 + 0.4 * i) - 0.3 * react;
      rotateWorld(b, new THREE.Quaternion().setFromAxisAngle(leftAx, a).multiply(new THREE.Quaternion().setFromAxisAngle(fwdW, 0.05 * Math.sin(now * 1.7 + i))));
    });
    // collar sits on the neck, under the face, not across it
    if (rig.scarf) {
      rig.scarf.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), TRIPPY_SCARF_PITCH));
      rig.scarf.updateMatrixWorld(true);
      const drop = rig.scarf.getWorldPosition(new THREE.Vector3());
      drop.y += TRIPPY_SCARF_DROP;
      rig.scarf.parent?.worldToLocal(drop);
      rig.scarf.position.copy(drop);
      rig.scarf.updateMatrixWorld(true);
    }
  });
  return (
    <group ref={body}>
      <primitive object={rig.model} />
    </group>
  );
}

function Trippy() {
  return TRIPPY_SKINNED ? <TrippySkinned /> : <TrippyRigid />;
}

const FOE_URL: Record<string, string> = {
  imp: IMP_URL,
  spore: "/models/squirrel.glb?v=3",
  minion: "/models/squirrel.glb?v=3",
  "fungal-beast": "/models/bull.glb?v=3",
  frog: "/models/bunny-sage.glb?v=3",
  sprite: "/models/bunny-sage.glb?v=3",
  specter: "/models/bunny-sage.glb?v=3",
  wolf: "/models/cat.glb?v=3",
  "wind-spirit": "/models/bunny-warrior.glb?v=3",
  knight: "/models/bunny-warrior.glb?v=3",
};

const FOE_SCALE: Record<string, number> = {
  imp: 0.72,
  spore: 0.8,
  minion: 0.7,
  "fungal-beast": 1.28,
  frog: 0.88,
  sprite: 0.82,
  specter: 0.92,
  wolf: 0.98,
  "wind-spirit": 1.12,
  knight: 1.0,
};

/** while Pusher's string covers a foe: its damage numbers sit this many m below the head
 *  and this many % of the screen width to the right of it */
const FLOAT_DROP = -0.5;
const FLOAT_SIDE = 7;

const FIGHT_PHASES = new Set(["choose", "enemy", "qte", "pause"]);
const foeP = new THREE.Vector3();
const hitDir = new THREE.Vector3();

// Foe life: idle breathing + weight shift, turn to face whoever is attacking
// it (else the party), and flinch/knock back when a hit lands on it.
function animateFoe(g: THREE.Group | null, seed: number, fid?: string) {
  if (!g || !g.parent) return;
  const t = sim.clock + seed;
  const br = Math.sin(t * 2.6);
  let sx = 1 - 0.022 * br;
  let sy = 1 + 0.04 * br;
  let rx = 0.03 * Math.sin(t * 1.7);
  const rz = 0.06 * Math.sin(t * 1.3);
  let px = 0;
  let py = 0;
  let pz = 0;
  let dz = 0; // sideways tip of a down reaction (roll about the depth axis)
  g.parent.getWorldPosition(foeP);
  const st = useGame.getState();
  let want = 0;
  if (st.fighters.length > 0 && FIGHT_PHASES.has(st.phase)) {
    let tx = sim.arenaX;
    let tz = sim.arenaZ + 2.0;
    const now = sim.clock * 1000;
    for (const id of ["warden", "pusher", "trippy"]) {
      const a = sim.act[id];
      const slot = SLOT_BY_ID[id];
      if (!a?.target || now > a.until + 400 || !slot) continue;
      if (Math.hypot(a.target[0] - foeP.x, a.target[2] - foeP.z) < 0.7) {
        tx = sim.arenaX + slot[0];
        tz = sim.arenaZ + slot[1];
      }
    }
    // arena foes' parents carry no rotation, so world yaw == local yaw
    want = Math.atan2(tx - foeP.x, tz - foeP.z);
  }
  const cur = (g.userData.yaw as number | undefined) ?? want;
  const yaw = cur + Math.atan2(Math.sin(want - cur), Math.cos(want - cur)) * 0.2;
  g.userData.yaw = yaw;
  // latest hit that has landed on this foe
  let hit: (typeof hits)[number] | null = null;
  for (const h of hits) {
    const u = sim.clock - h.at;
    if (u < 0 || u > 0.6) continue;
    if (Math.hypot(h.pos[0] - foeP.x, h.pos[2] - foeP.z) < h.radius) hit = h;
  }
  if (hit) {
    const u = sim.clock - hit.at;
    // snap back in 50ms, settle over ~0.45s
    const e = (u < 0.05 ? u / 0.05 : Math.exp(-(u - 0.05) * 6)) * hit.power;
    if (hit.from) hitDir.set(foeP.x - hit.from[0], 0, foeP.z - hit.from[2]).normalize();
    else hitDir.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    px = hitDir.x * 0.34 * e;
    pz = hitDir.z * 0.34 * e;
    py = 0.045 * e;
    rx -= 0.46 * e; // rock back, away from the blow
    sy -= 0.1 * e;
    sx += 0.07 * e;
  }
  // down reaction: a sideways knock-back (screen-right) that carries the body clear of Pusher S while it
  // tips onto its side, then it lies there until DEATH_HOLD_S after the killing blow and shrinks away
  const dead = fid ? dying[fid] : undefined;
  if (dead) {
    const u = Math.max(0, sim.clock - dead.at);
    const ef = Math.min(1, u / DEATH_FLY_S);
    const k = 1 - (1 - ef) * (1 - ef); // fast start, soft landing
    const gone = Math.min(1, Math.max(0, (u - DEATH_HOLD_S) / (DEATH_S - DEATH_HOLD_S)));
    dz += DEATH_TIP * k;
    px += DEATH_SLIDE * k;
    py += 0.22 * Math.sin(Math.PI * ef) - 0.05 * k; // small hop on the way out
    sy *= 1 - 0.15 * k;
    const sh = 1 - gone * gone;
    sx *= sh;
    sy *= sh;
  }
  g.position.set(px, py, pz);
  g.rotation.set(rx, yaw, rz + dz, "YXZ");
  g.scale.set(sx, sy, sx);
}

function Foe({ kind, tint, fid }: { kind: string; tint: string; fid?: string }) {
  const g = useRef<THREE.Group>(null);
  const seed = useMemo(() => Math.random() * 50, []);
  useFrame(() => animateFoe(g.current, seed, fid));
  return (
    <group ref={g}>
      <FoeBody kind={kind} tint={tint} />
    </group>
  );
}

function FoeBody({ kind, tint }: { kind: string; tint: string }) {
  const url = FOE_URL[kind];
  if (url) return <Rig url={url} scale={FOE_SCALE[kind] ?? 0.9} />;
  const boss = kind === "lord";
  const mini = kind === "fungal-beast" || kind === "wind-spirit";
  const s = boss ? 1.35 : mini ? 1.15 : 0.85;
  return (
    <group scale={s}>
      <mesh position={[0, 0.55, 0]}>
        {kind === "sprite" || kind === "wind-spirit" || kind === "specter" || kind === "minion" ? (
          <icosahedronGeometry args={[0.35, 0]} />
        ) : (
          <capsuleGeometry args={[0.22, 0.45, 4, 6]} />
        )}
        <meshStandardMaterial
          color={tint}
          emissive={tint}
          emissiveIntensity={kind === "lord" || kind === "sprite" ? 0.35 : 0.05}
          transparent={kind === "specter" || kind === "minion"}
          opacity={kind === "specter" || kind === "minion" ? 0.75 : 1}
        />
      </mesh>
      {boss && (
        <mesh position={[0.28, 0.7, 0.2]}>
          <sphereGeometry args={[0.12, 8, 6]} />
          <meshStandardMaterial color={"#c084fc"} emissive={"#a855f7"} emissiveIntensity={0.8} />
        </mesh>
      )}
    </group>
  );
}

function canOrbit() {
  return useGame.getState().phase !== "pause";
}

function useOrbitInput() {
  useEffect(() => {
    let drag: number | null = null;
    let lastX = 0;
    let lastY = 0;
    const touches = new Map<number, { x: number; y: number }>();
    let lastC = { x: 0, y: 0 };
    let lastSpread = 0;
    const centroid = () => {
      let x = 0;
      let y = 0;
      for (const t of touches.values()) {
        x += t.x;
        y += t.y;
      }
      return { x: x / touches.size, y: y / touches.size };
    };
    const spread = () => {
      const [a, b] = [...touches.values()];
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };
    const blocked = (t: EventTarget | null) =>
      t instanceof Element && Boolean(t.closest("button, a, input, textarea, select, .stick, [data-no-orbit]"));
    const down = (e: PointerEvent) => {
      if (blocked(e.target) || !canOrbit()) return;
      if (e.pointerType === "touch") {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 1) {
          drag = e.pointerId;
          lastX = e.clientX;
          lastY = e.clientY;
        } else if (touches.size >= 2) {
          drag = null;
          lastC = centroid();
          lastSpread = spread();
        }
        return;
      }
      if (e.button === 0 || e.button === 1 || e.button === 2) {
        drag = e.pointerId;
        lastX = e.clientX;
        lastY = e.clientY;
      }
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch") {
        if (!touches.has(e.pointerId)) return;
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (!canOrbit()) return;
        if (touches.size === 1 && drag === e.pointerId) {
          e.preventDefault();
          orbitBy(-(e.clientX - lastX) * 0.008, (e.clientY - lastY) * 0.006);
          lastX = e.clientX;
          lastY = e.clientY;
          return;
        }
        if (touches.size >= 2) {
          e.preventDefault();
          const c = centroid();
          orbitBy(-(c.x - lastC.x) * 0.008, (c.y - lastC.y) * 0.006);
          const sp = spread();
          if (lastSpread > 0 && sp > 0) zoomBy(lastSpread / sp);
          lastC = c;
          lastSpread = sp;
        }
        return;
      }
      if (drag !== e.pointerId || !canOrbit()) return;
      orbitBy(-(e.clientX - lastX) * 0.006, (e.clientY - lastY) * 0.005);
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const up = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      if (drag === e.pointerId) drag = null;
      if (touches.size === 1) {
        const only = [...touches.entries()][0];
        drag = only[0];
        lastX = only[1].x;
        lastY = only[1].y;
      } else if (touches.size >= 2) {
        lastC = centroid();
        lastSpread = spread();
      }
    };
    const wheel = (e: WheelEvent) => {
      if (!canOrbit() || blocked(e.target)) return;
      e.preventDefault();
      zoomBy(Math.exp(Math.max(-1, Math.min(1, e.deltaY * 0.0015))));
    };
    const ctx = (e: Event) => {
      if (!blocked(e.target)) e.preventDefault();
    };
    const key = (e: KeyboardEvent) => {
      // Round 15: Ctrl/Cmd/Alt+R is reload/find, not Recenter; R also
      // fired behind the Save/Load modal (phase stays explore/title)
      // and while typing in a field.
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const st = useGame.getState();
      if (st.saveMenu) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const p = st.phase;
      if (e.code === "KeyR" && !e.repeat && (p === "explore" || p === "talk" || p === "title" || p === "choose" || p === "enemy" || p === "qte" || p === "fieldqte")) recenterOrbit();
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("contextmenu", ctx);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("wheel", wheel);
      window.removeEventListener("contextmenu", ctx);
      window.removeEventListener("keydown", key);
    };
  }, []);
}

// last combo contact the Driver has turned into FX
let comboContactSeen = lastComboContactSeq();

function Driver() {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const phaseWas = useRef(useGame.getState().phase);
  const wasPaused = useRef(false);
  useEffect(() => {
    gl.domElement.style.touchAction = "none";
  }, [gl]);
  useOrbitInput();
  useFrame((_, delta) => {
    // Pause freezes the sim clock (and its timers with it): Pusher's
    // combo string, act clips and FX hold mid-pose and resume where
    // they stopped, instead of the remaining cuts being cancelled.
    if (useGame.getState().phase !== "pause") {
      sim.clock = advanceClock(sim.clock, Math.min(delta, 0.25) * sim.timeScale);
      tickSimTimers();
    }
    // combo contact FX: the sim timers just above emit the contact event in the same tick that applies the
    // damage and spawns the damage number. Consume it here, right after tickSimTimers, so flash / ring /
    // sparks are queued (at full size, see fx.tsx `full`) before BattleFx draws this frame.
    for (const c of comboContacts) {
      if (c.seq <= comboContactSeen) continue;
      comboContactSeen = c.seq;
      const big = c.ci === 4 ? 1.35 : 1;
      spawnFx({ kind: "flash", at: c.at, dur: 0.16, pos: c.to, color: "#ffe1e1", size: 0.2 * big, full: true });
      spawnFx({ kind: "ring", at: c.at, dur: 0.24, pos: c.to, color: "#ff5a6a", size: 0.4 * big, full: true });
      const from: [number, number, number] = [sim.arenaX + SLOT_BY_ID.pusher[0], 1.1, sim.arenaZ + SLOT_BY_ID.pusher[1]];
      spawnHit(c.at, c.to, { color: "#ffd6d0", power: c.ci >= 0 && c.ci < 4 ? 0.6 : 1, from, full: true });
      hitStopNow(c.at); // the clock for this frame is already advanced: the hit-stop starts next frame
    }
    sim.frames += 1;
    const dt = Math.min(delta, 0.05);
    const s = useGame.getState();
    if (phaseWas.current !== s.phase) {
      const was = phaseWas.current;
      const intoFight =
        s.fighters.length > 0 &&
        (s.phase === "choose" || s.phase === "enemy") &&
        (was === "explore" || was === "talk" || was === "fieldqte");
      if (was === "title" || was === "success" || was === "gameover" || intoFight) {
        orbit.yaw = ORBIT_DEFAULT.yaw;
        orbit.pitch = ORBIT_DEFAULT.pitch;
        orbit.dist = ORBIT_DEFAULT.dist;
        orbit.resetting = false;
      }
      // Leaving a fight: start behind the party, then hold that world angle.
      if ((was === "choose" || was === "enemy" || was === "qte") && s.phase === "explore") {
        orbit.yaw = sim.yaw;
        orbit.pitch = ORBIT_DEFAULT.pitch;
        orbit.dist = ORBIT_DEFAULT.dist;
        orbit.resetting = false;
      }
      phaseWas.current = s.phase;
    }
    // The watch is wall-clock time: don't feed it the 50ms physics clamp, or it
    // runs slow on any device under 20fps. But a visible sub-1fps frame
    // legitimately spans >1s — charging it nothing froze the watch on slow
    // devices. watchDelta charges the real span (bounded), and charges
    // nothing for a hidden tab or the first frame after a pause, so a
    // backgrounded resume never dumps its gap on the player.
    s.tick(watchDelta(delta, { hidden: document.hidden, wasPaused: wasPaused.current }));
    wasPaused.current = s.phase === "pause" || s.autoPaused;
    if (s.phase !== "pause") {
      let gx = 0;
      let gy = 0;
      const pads = navigator.getGamepads?.();
      if (pads) {
        for (const pad of pads) {
          if (!pad) continue;
          const rx = pad.axes[2] ?? 0;
          const ry = pad.axes[3] ?? 0;
          if (Math.hypot(rx, ry) > 0.18) {
            gx = rx;
            gy = ry;
          }
        }
      }
      if (lookJoy.x || lookJoy.y || gx || gy) orbitBy(-(lookJoy.x + gx) * 2.15 * dt, (lookJoy.y - gy) * 1.35 * dt);
    }
    if (s.phase === "explore") {
      const steer = steerAxis();
      const throttle = throttleAxis();
      consumeTaps();
      sim.yaw += steer * 2.6 * dt;
      const fx = -Math.sin(sim.yaw);
      const fz = -Math.cos(sim.yaw);
      const spd = throttle * 6.8;
      sim.speed = spd;
      let nx = sim.x + fx * spd * dt;
      let nz = sim.z + fz * spd * dt;
      const b = BOUNDS[s.region];
      nx = Math.max(b.minX, Math.min(b.maxX, nx));
      nz = Math.max(b.minZ, Math.min(b.maxZ, nz));
      if (s.region === "forest" && !s.flags.vines && nz < -12.6) nz = -12.6;
      // the guardian holds the gate: pushing on it starts the fight
      if (s.region === "forest" && !s.defeated.includes("f-beast") && nz < -27.2) {
        nz = -27.2;
        tryGuardEncounter("f-beast");
      }
      if (s.region === "grass" && !s.defeated.includes("g-spirit") && nz < -27.2) {
        nz = -27.2;
        tryGuardEncounter("g-spirit");
      }
      if (s.region === "grass" && !s.flags.burned && nx > 4.15) nx = 4.15;
      if (s.region === "castle" && !s.flags.lab && nz < -23.4) nz = -23.4;
      // pond: deep water blocks (slide along the bank); the ford is shallow
      if (inDeepWater(s.region, nx, nz) && !inDeepWater(s.region, sim.x, sim.z)) {
        if (!inDeepWater(s.region, nx, sim.z)) nz = sim.z;
        else if (!inDeepWater(s.region, sim.x, nz)) nx = sim.x;
        else {
          nx = sim.x;
          nz = sim.z;
        }
      }
      sim.x = nx;
      sim.z = nz;
      stepAggro(s.region, s.defeated, dt);
      tryEncounter();
      tryExit();
      void movementBlocked();
    } else {
      sim.speed = 0;
    }
    if (s.phase === "title" || s.phase === "success" || s.phase === "gameover") {
      const tPitch = Math.max(-0.35, Math.min(1.4, 0.2 + (orbit.pitch - ORBIT_DEFAULT.pitch)));
      const tDist = 6.2 * (orbit.dist / ORBIT_DEFAULT.dist);
      const th = Math.cos(tPitch) * tDist;
      look.set(0, 1.05, 0);
      desired.set(Math.sin(orbit.yaw) * th, Math.max(0.4, 1.05 + Math.sin(tPitch) * tDist), Math.cos(orbit.yaw) * th);
    } else if (s.fighters.length && (s.phase === "choose" || s.phase === "enemy" || s.phase === "qte" || s.phase === "pause")) {
      // Aspect-aware framing: fit ~3m half-width of the arena horizontally
      // (portrait phones are width-limited) and ~2.6m vertically.
      const cam = camera as THREE.PerspectiveCamera;
      const vHalf = THREE.MathUtils.degToRad(((cam.userData.baseFov as number | undefined) ?? cam.fov) / 2);
      const hHalf = Math.atan(Math.tan(vHalf) * cam.aspect);
      const dist = Math.max(3.9 / Math.tan(hHalf), (portraitAspect(cam) ? 3.1 : 3.7) / Math.tan(vHalf), 7);
      // On portrait the HUD owns the bottom ~40%: aim lower so the cast sits
      // in the upper-middle band between the party panels and the action grid.
      const portrait = cam.aspect < 1;
      // Battle orbit keeps the whole fight in frame: zoom-in is capped at 80%
      // of the fitted distance, pitch stays above the ground line, and once
      // the camera swings off the default side it frames the arena centre
      // (party ~2m in front, foes ~2.2m behind it) from at least the distance
      // that fits a 3.4m radius, so the heroes on the wings stay on screen.
      orbit.dist = Math.max(orbit.dist, ORBIT_DEFAULT.dist * 0.8);
      const spin = Math.min(1, Math.abs(Math.atan2(Math.sin(orbit.yaw), Math.cos(orbit.yaw))) / 0.55);
      const fitDist = 3.4 / Math.tan(Math.min(hHalf, vHalf)) + 1.0;
      const baseDist = Math.max(dist * (orbit.dist / ORBIT_DEFAULT.dist), fitDist * spin);
      const baseYaw = Math.atan2(BATTLE_DIR.x, BATTLE_DIR.z);
      const basePitch = Math.asin(THREE.MathUtils.clamp(BATTLE_DIR.y, -1, 1));
      const yaw = baseYaw + orbit.yaw;
      const pitch = THREE.MathUtils.clamp(basePitch + (orbit.pitch - ORBIT_DEFAULT.pitch), 0.08, 1.2);
      look.set(
        THREE.MathUtils.lerp(sim.arenaX + (portrait ? -0.35 : -1.1), sim.arenaX, spin),
        THREE.MathUtils.lerp(portrait ? -1.0 : -0.95, 0.6, spin),
        sim.arenaZ + THREE.MathUtils.lerp(0.3, 0.0, spin),
      );
      const cp = Math.cos(pitch);
      desired.set(look.x + Math.sin(yaw) * cp * baseDist, Math.max(0.35, look.y + Math.sin(pitch) * baseDist), look.z + Math.cos(yaw) * cp * baseDist);
    } else {
      if (orbit.resetting) {
        const r = 1 - Math.exp(-6 * dt);
        // R eases back behind the party. Otherwise the yaw is a world angle
        // and is not glued to facing, so turning or orbiting holds.
        const behind = sim.yaw;
        const dy = Math.atan2(Math.sin(behind - orbit.yaw), Math.cos(behind - orbit.yaw));
        orbit.yaw += dy * r;
        orbit.pitch += (ORBIT_DEFAULT.pitch - orbit.pitch) * r;
        orbit.dist += (ORBIT_DEFAULT.dist - orbit.dist) * r;
        if (Math.abs(dy) < 0.002 && Math.abs(ORBIT_DEFAULT.pitch - orbit.pitch) < 0.002 && Math.abs(ORBIT_DEFAULT.dist - orbit.dist) < 0.01) {
          orbit.yaw = behind;
          orbit.pitch = ORBIT_DEFAULT.pitch;
          orbit.dist = ORBIT_DEFAULT.dist;
          orbit.resetting = false;
        }
      }
      // World yaw. Adding sim.yaw here made every turn swing the lens
      // back behind the party instead of keeping the angle you set.
      const a = orbit.yaw;
      const h = Math.cos(orbit.pitch) * orbit.dist;
      desired.set(sim.x + Math.sin(a) * h, Math.max(0.35, 1.15 + Math.sin(orbit.pitch) * orbit.dist), sim.z + Math.cos(a) * h);
      look.set(sim.x, 1.15, sim.z);
    }
    keepCameraOut(desired);
    const cam = camera as THREE.PerspectiveCamera;
    if (cam.userData.baseFov === undefined) cam.userData.baseFov = cam.fov;
    const k = sim.snap ? 1 : 1 - Math.exp(-5.5 * dt);
    camera.position.lerp(desired, k);
    keepCameraOut(camera.position);
    camera.lookAt(look);
    sim.snap = false;
    // small punch-in (FOV) on each landed hit during battle
    let fov = cam.userData.baseFov as number;
    const pu = sim.clock - camPunch.at;
    if (s.fighters.length && FIGHT_PHASES.has(s.phase) && pu >= 0 && pu < 0.5) {
      const e = pu < 0.05 ? pu / 0.05 : Math.exp(-(pu - 0.05) * 8);
      fov *= 1 - 0.06 * camPunch.power * e;
    }
    if (Math.abs(cam.fov - fov) > 1e-4) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    if (import.meta.env.DEV) window.__controlsTest = {
      getYaw: () => sim.yaw,
      getSpeed: () => sim.speed,
      getX: () => sim.x,
      getZ: () => sim.z,
      setKeys: (codes: string[]) => setProbe(codes),
      setSteer: (v: number) => {
        joy.x = -v;
      },
      setThrottle: (v: number) => {
        joy.y = Math.max(-1, Math.min(1, v));
      },
      orbit: orbitBy,
      zoom: zoomBy,
      recenter: recenterOrbit,
      getFade: () => ({ ...fadeDebug }),
      decimated: () => decimateLog.slice(),
      setTimeScale: (k: number) => {
        sim.timeScale = k;
      },
      getFx: () => fxLog.slice(),
      getClock: () => sim.clock,
      weapon: WEAPON_CFG,
      arena: (id: string) => arenaPoint(useGame.getState().fighters, id),
      foes: () => useGame.getState().fighters.filter((f) => f.side === "enemy" && f.vigor > 0).map((f) => f.id),
      getOrbit: () => ({ yaw: orbit.yaw, pitch: orbit.pitch, dist: orbit.dist }),
      act: playAct,
      getClip: (who: string) => clipNow[who] ?? "",
      setPos: (x: number, z: number, yaw = sim.yaw) => {
        sim.x = x;
        sim.z = z;
        sim.yaw = yaw;
        sim.snap = true;
      },
      setRegion: (id: string) => {
        if (id !== "forest" && id !== "pond" && id !== "grass" && id !== "castle") return;
        resetSim(0, 11, 0);
        sim.safeUntil = 0;
        useGame.setState({ region: id, phase: "explore", fighters: [], field: null });
      },
    };
  });
  return null;
}
