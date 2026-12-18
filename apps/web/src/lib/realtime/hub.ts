"use client";
import { type AnimationFrame } from "@pokertop/shared";
import { AvatarDriver } from "../avatar/driver";
import { REALTIME_ENABLED, realtimeUrl } from "../config";
import { isLocalCameraOn, localDriver, onLocalFace } from "../face/localTracking";
import { initialRoomState, useRoom } from "../stores/room";
import { useSettings } from "../stores/settings";
import { useTracking } from "../stores/tracking";
import { RealtimeClient } from "./RealtimeClient";
import { isOwnFrame } from "./slots";

export { SELF_SLOT, isOwnFrame } from "./slots";

/** Remote players' drivers by server slot. Mutable, never React state. */
export const remoteDrivers = new Map<number, AvatarDriver>();

export function remoteDriver(slot: number): AvatarDriver {
  let d = remoteDrivers.get(slot);
  if (!d) {
    d = new AvatarDriver();
    remoteDrivers.set(slot, d);
  }
  return d;
}

let client: RealtimeClient | null = null;
let clientToken: string | null = null;
let users = 0;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let phoneLastAt = Number.NEGATIVE_INFINITY;
let phoneTimer: ReturnType<typeof setInterval> | null = null;
let unsubFace: (() => void) | null = null;
let unsubSettings: (() => void) | null = null;

function onFrame(frame: AnimationFrame, at: number): void {
  if (isOwnFrame(frame.playerSlot, useRoom.getState().mySlot)) {
    phoneLastAt = at;
    // A live desktop camera takes precedence over the phone.
    if (!isLocalCameraOn()) localDriver.pushRemote(frame, at);
    return;
  }
  remoteDriver(frame.playerSlot).pushRemote(frame, at);
}

function sharingWanted(): boolean {
  return useSettings.getState().sharingEnabled && useRoom.getState().facialTrackingAllowed;
}

function createClient(token: string): RealtimeClient {
  const c = new RealtimeClient(realtimeUrl(), { type: "auth", token }, {
    onState: (connection, detail) => useRoom.setState({ connection, connectionDetail: detail ?? null }),
    onFrame,
    onControl: (msg) => {
      switch (msg.type) {
        case "welcome":
          useRoom.setState({ myPlayerId: msg.playerId, lastError: null });
          break;
        case "joined":
          useRoom.setState({ roomId: msg.roomId, mySlot: msg.slot, facialTrackingAllowed: msg.facialTrackingAllowed });
          c.setSharing(sharingWanted());
          break;
        case "roster": {
          const current = useRoom.getState().roomId;
          if (current && msg.roomId && msg.roomId !== current) break;
          const present = new Set(msg.members.map((m) => m.slot));
          for (const slot of [...remoteDrivers.keys()]) if (!present.has(slot)) remoteDrivers.delete(slot);
          for (const m of msg.members) if (!m.sharing) remoteDrivers.get(m.slot)?.reset();
          useRoom.setState({ roster: msg.members });
          break;
        }
        case "table":
          if (msg.roomId === useRoom.getState().roomId) useRoom.setState({ tableVersion: msg.version });
          break;
        case "error":
          useRoom.setState({ lastError: { code: msg.code, message: msg.message } });
          break;
      }
    },
  });
  return c;
}

function teardown(): void {
  client?.close();
  client = null;
  clientToken = null;
  unsubFace?.();
  unsubSettings?.();
  unsubFace = unsubSettings = null;
  if (phoneTimer) clearInterval(phoneTimer);
  phoneTimer = null;
  remoteDrivers.clear();
  useRoom.setState({ ...initialRoomState });
  useTracking.setState({ phoneActive: false });
}

/**
 * Reference-counted app-wide connection (lobby, studio and table share it so
 * phone frames keep driving your avatar while you navigate). Returns a release fn.
 */
export function acquireRealtime(token: string): () => void {
  if (!REALTIME_ENABLED) return () => undefined;
  if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
  if (client && clientToken !== token) teardown();
  if (!client) {
    client = createClient(token);
    clientToken = token;
    client.connect();
    unsubFace = onLocalFace((face, t) => {
      if (useRoom.getState().mySlot === null || !sharingWanted()) return;
      client?.offerFrame(t, face.blendshapes, face.head, face.status);
    });
    unsubSettings = useSettings.subscribe((s, prev) => {
      if (s.sharingEnabled !== prev.sharingEnabled) client?.setSharing(sharingWanted());
    });
    phoneTimer = setInterval(() => {
      const active = performance.now() - phoneLastAt < 1500;
      if (useTracking.getState().phoneActive !== active) useTracking.setState({ phoneActive: active });
    }, 500);
  }
  users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    users = Math.max(0, users - 1);
    if (users === 0) closeTimer = setTimeout(teardown, 4000);
  };
}

export function joinRoom(roomId: string): void {
  useRoom.setState({ roomId, mySlot: null, roster: [], facialTrackingAllowed: false });
  client?.join(roomId);
}

export function leaveRoom(): void {
  client?.leave();
  remoteDrivers.clear();
  useRoom.setState({ roomId: null, mySlot: null, roster: [], facialTrackingAllowed: false });
}
