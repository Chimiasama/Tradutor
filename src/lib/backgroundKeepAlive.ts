import { Capacitor, registerPlugin } from "@capacitor/core";

interface BackgroundKeepAlivePlugin {
  start(options: { title: string; body: string }): Promise<{ started?: boolean }>;
  update(options: { title: string; body: string }): Promise<void>;
  stop(): Promise<void>;
}

const nativeKeepAlive = registerPlugin<BackgroundKeepAlivePlugin>("BackgroundKeepAlive");

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

let activeSessions = 0;
let webWakeLock: WakeLockSentinelLike | null = null;

async function acquireWebWakeLock(): Promise<void> {
  if (typeof navigator === "undefined" || webWakeLock) return;
  try {
    const wl = (navigator as Navigator & {
      wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> };
    }).wakeLock;
    if (wl) {
      webWakeLock = await wl.request("screen");
    }
  } catch {
    // Ignore when Wake Lock API is unavailable or blocked.
  }
}

async function releaseWebWakeLock(): Promise<void> {
  if (!webWakeLock) return;
  const sentinel = webWakeLock;
  webWakeLock = null;
  try {
    await sentinel.release();
  } catch {
    // Ignore release errors.
  }
}

export async function startBackgroundKeepAlive(title: string, body: string): Promise<void> {
  activeSessions += 1;

  if (Capacitor.isNativePlatform()) {
    try {
      await nativeKeepAlive.start({ title, body });
    } catch {
      // Never block translation/export if the OS denies foreground start.
    }
    return;
  }

  await acquireWebWakeLock();
}

export async function updateBackgroundKeepAlive(title: string, body: string): Promise<void> {
  if (!Capacitor.isNativePlatform() || activeSessions <= 0) return;
  try {
    await nativeKeepAlive.update({ title, body });
  } catch {
    // Best-effort notification progress update.
  }
}

export async function stopBackgroundKeepAlive(): Promise<void> {
  activeSessions = Math.max(0, activeSessions - 1);
  if (activeSessions > 0) return;

  if (Capacitor.isNativePlatform()) {
    try {
      await nativeKeepAlive.stop();
    } catch {
      // Ignore stop errors.
    }
    return;
  }

  await releaseWebWakeLock();
}
