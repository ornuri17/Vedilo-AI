// The device-motion probe (2.5.4 Motion Actuation; decision #190, wave 2 card 8; decision #198).
//
// It runs only when the page's window listens for devicemotion, deviceorientation or
// deviceorientationabsolute. Chromium connects a page to its sensors when the page starts listening,
// and a page that found none then gets nothing more, so the readings can't reach the page under
// test after the fact. The probe opens a fresh tab in the run's own browser context (its cookies,
// viewport and network guard), turns on the browser's virtual motion sensors through CDP before it
// loads the page's URL there, and grants the sensor permissions for the page's origin. Then:
// - it reads the tree, waits as long as the motion will take with no input, and reads it again: what
//   changed in that still window changed by itself;
// - it shakes and tilts the device through the sensors (the browser sends the events, never a page
//   script), and reads the tree again;
// - it clears every reading, asks the browser that none is left, closes the tab, and puts the
//   permissions back as they were. It throws when a reading or a permission isn't put back.
// The page under test is only read. What the motion changed, past the still window, is kept as
// counts and a scrubbed diff; no URL is kept.

import type { Browser, CDPSession, Page } from "playwright";
import { MOTION_SENSORS, type A11ySnapshot, type DeviceMotionChanges, type DeviceMotionProbe, type FrameMotionListeners, type MotionListenerCounts, type MotionSensor, type TreeDiff } from "@vedilo/shared";
import { cdpSession, release } from "./cdp.ts";
import { diffSnapshots } from "./diff.ts";
import { frameMotionListeners, motionCounts, windowListeners } from "./listeners.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { scrubJson } from "./scrub.ts";
import { captureTree } from "./snapshot.ts";

/** The permissions Chromium asks for before it sends device motion and orientation events. */
export const SENSOR_PERMISSIONS = ["accelerometer", "gyroscope", "magnetometer"] as const;
type PermissionState = "granted" | "denied" | "prompt";

/** One step of the emulated motion: the readings of every sensor at once. */
export interface MotionReading {
  /** Acceleration with gravity, m/s². */
  accelerometer: { x: number; y: number; z: number };
  /** Acceleration without gravity, m/s². */
  linearAcceleration: { x: number; y: number; z: number };
  /** Rotation rate, rad/s. */
  gyroscope: { x: number; y: number; z: number };
  /** The device's orientation as a unit quaternion. */
  orientation: { x: number; y: number; z: number; w: number };
}

const S = Math.sin(Math.PI / 8); // a 45° turn as a quaternion: sin and cos of 22.5°
const C = Math.cos(Math.PI / 8);
const G = 9.8;
const FLAT: MotionReading = { accelerometer: { x: 0, y: 0, z: G }, linearAcceleration: { x: 0, y: 0, z: 0 }, gyroscope: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } };
const shake = (sign: 1 | -1): MotionReading => ({ accelerometer: { x: 20 * sign, y: 4 * sign, z: G }, linearAcceleration: { x: 20 * sign, y: 4 * sign, z: 0 }, gyroscope: { x: 3 * sign, y: 3 * sign, z: 0 }, orientation: FLAT.orientation });
const tilt = (orientation: MotionReading["orientation"]): MotionReading => ({ ...FLAT, orientation });

/**
 * The motion sent, one reading per step: a shake from side to side (about 2 g, well past the usual
 * shake thresholds, with the change between readings that shake detectors look for), then a 45° tilt
 * forward, back, left and right, ending flat and still.
 */
export const MOTION_SEQUENCE: readonly MotionReading[] = [
  FLAT, shake(1), shake(-1), shake(1), shake(-1), shake(1), shake(-1), FLAT,
  tilt({ x: S, y: 0, z: 0, w: C }), tilt({ x: -S, y: 0, z: 0, w: C }), tilt({ x: 0, y: S, z: 0, w: C }), tilt({ x: 0, y: -S, z: 0, w: C }),
  FLAT,
];

export interface DeviceMotionOptions {
  /** Time between two readings. */
  stepMs?: number;
  /** Quiet time after the fresh page's load, before the first read. */
  loadQuietMs?: number;
  /** Time after the last reading for the page to show what the motion did. */
  afterMs?: number;
  /** The fresh page's load limit. */
  loadTimeoutMs?: number;
}

const DEFAULTS = { stepMs: 80, loadQuietMs: 500, afterMs: 300, loadTimeoutMs: 15_000 };

/** Sets one reading on every sensor. */
async function sendReading(cdp: CDPSession, reading: MotionReading): Promise<void> {
  const xyz = { accelerometer: reading.accelerometer, "linear-acceleration": reading.linearAcceleration, gyroscope: reading.gyroscope } as const;
  for (const type of MOTION_SENSORS) {
    const value = type === "relative-orientation" || type === "absolute-orientation" ? { quaternion: reading.orientation } : { xyz: xyz[type] };
    await cdp.send("Emulation.setSensorOverrideReadings", { type, reading: value });
  }
}

/** The sensors still overridden on `cdp`'s page, asked of the browser: empty once every reading is cleared. */
export async function overriddenSensors(cdp: CDPSession): Promise<MotionSensor[]> {
  const out: MotionSensor[] = [];
  for (const type of MOTION_SENSORS) {
    const overridden = await cdp.send("Emulation.getOverriddenSensorInformation", { type }).then(() => true, () => false);
    if (overridden) out.push(type);
  }
  return out;
}

/** Turns every virtual sensor on (`enabled`) or off. Off clears its readings. */
async function setSensors(cdp: CDPSession, enabled: boolean): Promise<void> {
  for (const type of MOTION_SENSORS) await cdp.send("Emulation.setSensorOverrideEnabled", { enabled, type });
}

/** Clears every reading and checks with the browser that none is left; throws when one is. */
export async function clearReadings(cdp: CDPSession): Promise<void> {
  await setSensors(cdp, false);
  const left = await overriddenSensors(cdp);
  if (left.length > 0) throw new Error(`the device-motion probe couldn't clear the readings of ${left.join(", ")}`);
}

/** The sensors the page started, as the browser reports them (a sampling frequency asked for). */
async function sensorsInUse(cdp: CDPSession): Promise<MotionSensor[]> {
  const out: MotionSensor[] = [];
  for (const type of MOTION_SENSORS) {
    const { requestedSamplingFrequency } = await cdp.send("Emulation.getOverriddenSensorInformation", { type });
    if (requestedSamplingFrequency > 0) out.push(type);
  }
  return out;
}

/**
 * The sensor permissions' states for the page's origin, read in an isolated world of the page's main
 * frame: the page's own script can replace `navigator.permissions.query` in its world, not in that
 * one. Reads only.
 */
export async function permissionStates(page: Page): Promise<PermissionState[]> {
  const cdp = await cdpSession(page);
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "vedilo-permissions" });
  const expression = `Promise.all(${JSON.stringify(SENSOR_PERMISSIONS)}.map((name) => navigator.permissions.query({ name }).then((status) => status.state)))`;
  const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression, contextId: executionContextId, awaitPromise: true, returnByValue: true });
  const states = result.value as unknown;
  const known = (state: unknown): state is PermissionState => state === "granted" || state === "denied" || state === "prompt";
  if (exceptionDetails || !Array.isArray(states) || states.length !== SENSOR_PERMISSIONS.length || !states.every(known)) {
    throw new Error(`the device-motion probe couldn't read the sensor permissions: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? JSON.stringify(states)}`);
  }
  return states;
}

/**
 * One browser-level CDP session per browser, for the permissions, never detached. Chromium resets
 * every permission override of a browser context when the session that set one detaches, the run's
 * own grants with them, so a page's session (closed with its tab) can't be used.
 */
const browserSessions = new WeakMap<Browser, Promise<CDPSession>>();
function browserSession(page: Page): Promise<CDPSession> {
  const browser = page.context().browser();
  if (!browser) throw new Error("the device-motion probe needs a launched browser to set the sensor permissions (a persistent context has none)");
  let session = browserSessions.get(browser);
  if (!session) {
    session = browser.newBrowserCDPSession();
    browserSessions.set(browser, session);
  }
  return session;
}

async function setPermissions(cdp: CDPSession, origin: string, browserContextId: string, states: readonly PermissionState[]): Promise<void> {
  for (const [index, name] of SENSOR_PERMISSIONS.entries()) {
    await cdp.send("Browser.setPermission", { permission: { name }, setting: states[index]!, origin, browserContextId });
  }
}

/**
 * The motion's diff (`still` to `moved`), less every change in a part of the page that changed by
 * itself in the still window (`first` to `still`). A part is a node and its parent: a text that
 * changes gets a new key each time (a ticking clock), but its parent stays.
 */
export function pastStill(first: A11ySnapshot, still: A11ySnapshot, moved: A11ySnapshot): TreeDiff {
  const self = diffSnapshots(first, still);
  const motion = diffSnapshots(still, moved);
  const parts = new Set<string>();
  const mark = (snapshot: A11ySnapshot, key: string) => {
    parts.add(key);
    const parent = snapshot.nodes[key]?.parent;
    if (parent) parts.add(parent);
  };
  self.added.forEach((key) => mark(still, key));
  self.removed.forEach((key) => mark(first, key));
  self.changed.forEach((entry) => mark(still, entry.key));
  self.liveRegionChanges.forEach((entry) => parts.add(entry.root));
  const outside = (snapshot: A11ySnapshot, key: string) => !parts.has(key) && !parts.has(snapshot.nodes[key]?.parent ?? "");
  const selfFocus = self.focus.from !== self.focus.to;
  return {
    added: motion.added.filter((key) => outside(moved, key)),
    removed: motion.removed.filter((key) => outside(still, key)),
    changed: motion.changed.filter((entry) => outside(moved, entry.key)),
    focus: selfFocus ? { from: motion.focus.to, to: motion.focus.to } : motion.focus,
    liveRegionChanges: motion.liveRegionChanges.filter((entry) => !parts.has(entry.root)),
  };
}

function changesOf(diff: TreeDiff, navigated: boolean): DeviceMotionChanges {
  return { added: diff.added.length, removed: diff.removed.length, changed: diff.changed.length, liveRegions: diff.liveRegionChanges.length, focusMoved: diff.focus.from !== diff.focus.to, navigated };
}

const anyChange = (changes: DeviceMotionChanges) => changes.added + changes.removed + changes.changed + changes.liveRegions > 0 || changes.focusMoved || changes.navigated;
const sameDocument = (a: string, b: string) => a.split("#")[0] === b.split("#")[0];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Loads `page`'s URL in a fresh tab of its browser context with the virtual sensors on, and sends
 * the motion there. The page under test is read only for its permissions. Throws when a reading or a
 * permission isn't put back.
 */
export async function emulateMotion(page: Page, listeners: MotionListenerCounts, frameMotion: FrameMotionListeners, options: DeviceMotionOptions = {}): Promise<DeviceMotionProbe> {
  const { stepMs, loadQuietMs, afterMs, loadTimeoutMs } = { ...DEFAULTS, ...options };
  const url = page.url();
  const base = { kind: "device-motion" as const, listeners, frameMotion, sensorsUsed: [] as MotionSensor[], evidence: [] };
  const origin = URL.canParse(url) ? new URL(url).origin : "null";
  if (origin === "null") return { ...base, outcome: "not-loaded" };

  const before = await permissionStates(page);
  const permissions = await browserSession(page);
  const fresh = await page.context().newPage();
  const cdp = await page.context().newCDPSession(fresh);
  const { targetInfo } = await cdp.send("Target.getTargetInfo");
  const contextId = targetInfo.browserContextId!;
  let sensorsOn = false;
  try {
    await setPermissions(permissions, origin, contextId, SENSOR_PERMISSIONS.map(() => "granted"));
    await setSensors(cdp, true);
    sensorsOn = true;
    const loaded = await fresh.goto(url, { waitUntil: "load", timeout: loadTimeoutMs }).then(() => sameDocument(fresh.url(), url), () => false);
    if (!loaded) return { ...base, outcome: "not-loaded" };
    await wait(loadQuietMs);
    const sensorsUsed = await sensorsInUse(cdp);
    if (sensorsUsed.length === 0) return { ...base, outcome: "not-delivered" };

    // The still window, as long as the motion, then the motion.
    const motionMs = MOTION_SEQUENCE.length * stepMs + afterMs;
    const first: A11ySnapshot = (await captureTree(fresh)).snapshot;
    await wait(motionMs);
    const still: A11ySnapshot = (await captureTree(fresh)).snapshot;
    for (const reading of MOTION_SEQUENCE) {
      await sendReading(cdp, reading);
      await wait(stepMs);
    }
    await wait(afterMs);
    let navigated = !sameDocument(fresh.url(), url);
    let moved: A11ySnapshot | undefined;
    if (!navigated) {
      moved = await captureTree(fresh).then((tree) => tree.snapshot, () => undefined);
      navigated = moved === undefined; // a new document took the tree away while it was read
    }
    const diff = moved ? pastStill(first, still, moved) : undefined;
    const changes = diff ? changesOf(diff, navigated) : changesOf({ added: [], removed: [], changed: [], focus: { from: "", to: "" }, liveRegionChanges: [] }, navigated);
    if (!anyChange(changes)) return { ...base, sensorsUsed, outcome: "unchanged" };
    return { ...base, sensorsUsed, outcome: "changed", changes, ...(diff ? { diff: scrubJson(diff) } : {}) };
  } finally {
    try {
      if (sensorsOn) await clearReadings(cdp);
    } finally {
      await fresh.close().catch(() => undefined);
      await setPermissions(permissions, origin, contextId, before).catch(() => undefined);
      const after = await permissionStates(page);
      if (after.some((state, index) => state !== before[index])) throw new Error(`the device-motion probe couldn't put the sensor permissions back (${SENSOR_PERMISSIONS.join(", ")}: ${before.join(", ")} before, ${after.join(", ")} after)`);
    }
  }
}

/** The window's device motion and orientation listeners on the page under test. Reads only. */
export async function motionListeners(page: Page): Promise<MotionListenerCounts> {
  const cdp = await cdpSession(page);
  const group = `vedilo-motion-${Math.random().toString(36).slice(2)}`;
  try {
    return motionCounts(await windowListeners(cdp, group));
  } finally {
    await release(cdp, group);
  }
}

/**
 * The device-motion plan probe (risk submit: a shake may submit or undo). With no motion listener on
 * the top window it sends nothing; its frames' windows are read and recorded for the check. The step's view is the page under test as it is; the probe's record,
 * scrubbed, is its evidence.
 */
export async function observeDeviceMotion(page: Page, context: ObserveContext, options: DeviceMotionOptions = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const prefix = `${context.flowId}-${stepId}`;
  const listeners = await motionListeners(page);
  const frameMotion = await frameMotionListeners(page);
  const listening = Object.values(listeners).some((count) => count > 0);
  const probe: DeviceMotionProbe = listening ? await emulateMotion(page, listeners, frameMotion, options) : { kind: "device-motion", listeners, frameMotion, outcome: "no-listener", sensorsUsed: [], evidence: [] };
  if (listening) {
    const { outcome, sensorsUsed, changes, diff } = probe;
    probe.evidence = [await context.evidence.putJson("tree_diff", `${prefix}-device-motion.json`, { listeners, frameMotion, outcome, sensorsUsed, changes, diff })];
  }
  const tree = await captureTree(page);
  const evidence = [await context.evidence.putSnapshot(`${prefix}-after.json`, tree.snapshot), ...probe.evidence];
  const intent = listening ? "shake and tilt the device through the browser's motion sensors, in a fresh tab at the page's URL" : "look for device motion listeners";
  return { observation: stepObservation(context, stepId, intent, { after: tree.snapshot, probes: [probe], evidence }), tree };
}
