import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Battery from "expo-battery";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Platform, Text } from "react-native";
import { batteryAllowsNewWork, batteryCrossedBelowMinimum, heartbeatIsFresh, PRESENCE_HEARTBEAT_TTL_MS, runnerPresence } from "@market-runs/domain";
import type { LocationFix, RunnerRiskAlert } from "@market-runs/proto";
import {
  getRunnerMarketGeofence,
  loadActiveParticipant,
  loadSession,
  reportRunnerTelemetry,
  useActiveMarket,
  useActiveParticipant,
} from "../../api";
import { Button, Card, KeyValue, Pill, Section, s } from "../../ui";
import { backgroundTasksActive, batteryPercent } from "./presence-rules";

export { batteryPercent } from "./presence-rules";

const LOCATION_TASK = "market-runs-runner-location";
const GEOFENCE_TASK = "market-runs-runner-geofence";
const CONSENT_KEY = "market-runs:runner-presence-consent-v1";
const CONFIG_KEY = "market-runs:runner-presence-task-v1";
const CONSENT_VERSION = "runner-presence-v1";
const FOREGROUND_INTERVAL_MS = 20_000;

interface PresenceTaskConfig {
  runnerId: string;
  marketId: string;
  currentRunId: string | null;
  consentVersion: typeof CONSENT_VERSION;
}

async function currentBattery(): Promise<{ batteryLevel: number; batteryObservedAt: number }> {
  const batteryLevel = batteryPercent(await Battery.getBatteryLevelAsync());
  if (batteryLevel === null) throw new Error("Battery level is unavailable. New work requires a device reading of at least 50%.");
  return { batteryLevel, batteryObservedAt: Date.now() };
}

async function config(): Promise<PresenceTaskConfig | null> {
  const consent = await AsyncStorage.getItem(CONSENT_KEY).catch(() => null);
  if (consent !== CONSENT_VERSION) return null;
  const raw = await AsyncStorage.getItem(CONFIG_KEY).catch(() => null);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as PresenceTaskConfig;
    return value.consentVersion === CONSENT_VERSION && value.runnerId && value.marketId ? value : null;
  } catch { return null; }
}

async function backgroundTick(fix?: LocationFix): Promise<void> {
  const saved = await config();
  if (!saved) {
    await stopBackgroundPresence();
    return;
  }
  const [participant, session] = await Promise.all([loadActiveParticipant(), loadSession()]);
  if (!session || participant?.id !== saved.runnerId || participant.role !== "runner") {
    await stopBackgroundPresence();
    return;
  }
  const position: LocationFix = fix ? fix : await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).then((value): LocationFix => ({
    latitude: value.coords.latitude,
    longitude: value.coords.longitude,
    accuracyMeters: value.coords.accuracy ?? Number.POSITIVE_INFINITY,
    observedAt: value.timestamp,
  }));
  const battery = await currentBattery();
  await reportRunnerTelemetry({
    runnerId: saved.runnerId,
    marketId: saved.marketId,
    location: position,
    heartbeatAt: Date.now(),
    ...battery,
    ...(saved.currentRunId ? { currentRunId: saved.currentRunId } : {}),
  });
}

if (Platform.OS !== "web") {
  try {
    if (!TaskManager.isTaskDefined(LOCATION_TASK)) {
      TaskManager.defineTask<{ locations: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
        if (error || !(await config())) return;
        const latest = data?.locations?.at(-1);
        await backgroundTick(latest ? {
          latitude: latest.coords.latitude,
          longitude: latest.coords.longitude,
          accuracyMeters: latest.coords.accuracy ?? Number.POSITIVE_INFINITY,
          observedAt: latest.timestamp,
        } : undefined).catch(() => undefined);
      });
    }
    if (!TaskManager.isTaskDefined(GEOFENCE_TASK)) {
      TaskManager.defineTask(GEOFENCE_TASK, async ({ error }) => {
        if (error || !(await config())) return;
        // A callback is only a hint. Fresh GPS and server expiry decide Presence;
        // operating-system exit delivery is best-effort, never guaranteed.
        await backgroundTick().catch(() => undefined);
      });
    }
  } catch {
    // Expo Go/web can lack task registration; foreground Presence remains available.
  }
}

export async function stopBackgroundPresence(): Promise<void> {
  await AsyncStorage.removeItem(CONFIG_KEY).catch(() => undefined);
  if (Platform.OS === "web") return;
  await Promise.all([
    Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).then((started) => started ? Location.stopLocationUpdatesAsync(LOCATION_TASK) : undefined),
    Location.hasStartedGeofencingAsync(GEOFENCE_TASK).then((started) => started ? Location.stopGeofencingAsync(GEOFENCE_TASK) : undefined),
  ]).catch(() => undefined);
}

export async function stopRunnerPresence(): Promise<void> {
  await AsyncStorage.removeItem(CONSENT_KEY).catch(() => undefined);
  await stopBackgroundPresence();
}

async function startBackgroundPresence(input: PresenceTaskConfig): Promise<void> {
  if (Platform.OS === "web" || !(await TaskManager.isAvailableAsync())) throw new Error("Background telemetry needs a native development or production build. Foreground Presence is still available.");
  const permission = await Location.requestBackgroundPermissionsAsync();
  if (!permission.granted) throw new Error("Background location was denied. Foreground Presence remains available while the app is open.");
  const geofence = await getRunnerMarketGeofence(input.marketId);
  if (!geofence) throw new Error("This Market has no geofence. Foreground Presence remains available; background geofencing was not started.");
  await AsyncStorage.setItem(CONFIG_KEY, JSON.stringify(input));
  await Location.startLocationUpdatesAsync(LOCATION_TASK, {
    accuracy: Location.Accuracy.High,
    timeInterval: FOREGROUND_INTERVAL_MS,
    distanceInterval: 25,
    deferredUpdatesInterval: FOREGROUND_INTERVAL_MS,
    deferredUpdatesDistance: 25,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: "Runner Presence is on",
      notificationBody: "Market Runs sends GPS, heartbeat, and battery telemetry for delivery availability and Run safety.",
      notificationColor: "#176B45",
      killServiceOnDestroy: true,
    },
  });
  await Location.startGeofencingAsync(GEOFENCE_TASK, [{
    identifier: `market-geofence-${input.marketId}`,
    ...geofence,
    notifyOnEnter: true,
    notifyOnExit: true,
  }]);
}

export interface PresenceController {
  enabled: boolean;
  background: boolean;
  restoring: boolean;
  batteryLevel: number | null;
  fresh: boolean;
  stale: boolean;
  error: string | null;
  alerts: RunnerRiskAlert[];
  start: (background: boolean) => Promise<boolean>;
  stop: () => Promise<void>;
  refresh: () => Promise<boolean>;
}

export function useRunnerPresence(activeRunId: string | null): PresenceController {
  const market = useActiveMarket();
  const { participant } = useActiveParticipant();
  const [enabled, setEnabled] = useState(false);
  const [background, setBackground] = useState(false);
  const [restoring, setRestoring] = useState(Platform.OS !== "web");
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);
  const [geofence, setGeofence] = useState<{ center: { latitude: number; longitude: number }; radiusMeters: number } | null>(null);
  const [lastHeartbeatAt, setLastHeartbeatAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<RunnerRiskAlert[]>([]);
  const [now, setNow] = useState(Date.now());
  const latestFix = useRef<LocationFix | null>(null);
  const sending = useRef(false);
  const restoreVersion = useRef(0);
  const activeRunRef = useRef(activeRunId);
  activeRunRef.current = activeRunId;

  const send = useCallback(async (): Promise<boolean> => {
    if (!participant || !latestFix.current || sending.current) return false;
    sending.current = true;
    try {
      const battery = await currentBattery();
      setBatteryLevel(battery.batteryLevel);
      const heartbeatAt = Date.now();
      const result = await reportRunnerTelemetry({
        runnerId: participant.id,
        marketId: market,
        location: latestFix.current,
        heartbeatAt,
        ...battery,
        ...(activeRunRef.current ? { currentRunId: activeRunRef.current } : {}),
      });
      setLastHeartbeatAt(heartbeatAt);
      setAlerts(result.alerts);
      setError(null);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      sending.current = false;
    }
  }, [participant?.id, market]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!participant) return undefined;
    const version = restoreVersion.current;
    let cancelled = false;
    setRestoring(true);
    void (async () => {
      const saved = await config();
      if (!saved || saved.runnerId !== participant.id || saved.marketId !== market || participant.role !== "runner") return;
      const [status, nextGeofence] = await Promise.all([
        Platform.OS === "web"
          ? Promise.resolve({ locationStarted: false, geofenceStarted: false })
          : Promise.all([
            Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false),
            Location.hasStartedGeofencingAsync(GEOFENCE_TASK).catch(() => false),
          ]).then(([locationStarted, geofenceStarted]) => ({ locationStarted, geofenceStarted })),
        getRunnerMarketGeofence(saved.marketId).catch(() => null),
      ]);
      if (cancelled || restoreVersion.current !== version) return;
      if (nextGeofence) setGeofence({ center: { latitude: nextGeofence.latitude, longitude: nextGeofence.longitude }, radiusMeters: nextGeofence.radius });
      setEnabled(true);
      setBackground(backgroundTasksActive(status));
    })().catch((cause) => {
      if (!cancelled && restoreVersion.current === version) setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => {
      if (!cancelled && restoreVersion.current === version) setRestoring(false);
    });
    return () => { cancelled = true; };
  }, [participant?.id, participant?.role, market]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;
    const update = (value: Location.LocationObject) => {
      latestFix.current = {
        latitude: value.coords.latitude,
        longitude: value.coords.longitude,
        accuracyMeters: value.coords.accuracy ?? Number.POSITIVE_INFINITY,
        observedAt: value.timestamp,
      };
      void send();
    };
    void Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: FOREGROUND_INTERVAL_MS, distanceInterval: 25 }, update)
      .then((value) => { subscription = value; })
      .catch((cause) => { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); });
    const heartbeat = setInterval(() => { void send(); }, FOREGROUND_INTERVAL_MS);
    const batterySubscription = Battery.addBatteryLevelListener((event) => {
      const level = batteryPercent(event.batteryLevel);
      setBatteryLevel(level);
      if (activeRunRef.current) void send();
    });
    return () => {
      cancelled = true;
      subscription?.remove();
      clearInterval(heartbeat);
      batterySubscription.remove();
    };
  }, [enabled, send]);

  const start = async (wantBackground: boolean): Promise<boolean> => {
    if (!participant) return false;
    restoreVersion.current += 1;
    setRestoring(false);
    setError(null);
    try {
      await AsyncStorage.setItem(CONSENT_KEY, CONSENT_VERSION);
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) throw new Error("Foreground precise location is required for Runner Presence. New work remains blocked; no background task was started.");
      const nextGeofence = await getRunnerMarketGeofence(market);
      if (!nextGeofence) throw new Error("This Market has no geofence. Presence and new work remain unavailable.");
      setGeofence({ center: { latitude: nextGeofence.latitude, longitude: nextGeofence.longitude }, radiusMeters: nextGeofence.radius });
      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
      latestFix.current = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracyMeters: position.coords.accuracy ?? Number.POSITIVE_INFINITY,
        observedAt: position.timestamp,
      };
      setEnabled(true);
      const sent = await send();
      if (wantBackground && sent) {
        try {
          await startBackgroundPresence({ runnerId: participant.id, marketId: market, currentRunId: activeRunId, consentVersion: CONSENT_VERSION });
          setBackground(true);
        } catch (cause) {
          await stopBackgroundPresence();
          setBackground(false);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }
      return sent;
    } catch (cause) {
      await stopRunnerPresence();
      setEnabled(false);
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  };

  const stop = async (): Promise<void> => {
    restoreVersion.current += 1;
    setRestoring(false);
    setEnabled(false);
    setBackground(false);
    setLastHeartbeatAt(null);
    await stopRunnerPresence();
  };

  useEffect(() => {
    if (!background || !participant) return;
    void AsyncStorage.getItem(CONFIG_KEY).then((raw) => {
      const saved = raw ? JSON.parse(raw) as PresenceTaskConfig : null;
      if (!saved || saved.runnerId !== participant.id) return;
      return AsyncStorage.setItem(CONFIG_KEY, JSON.stringify({ ...saved, marketId: market, currentRunId: activeRunId }));
    }).catch(() => undefined);
  }, [background, participant?.id, market, activeRunId]); // eslint-disable-line react-hooks/exhaustive-deps

  const fix = latestFix.current;
  const present = runnerPresence({ now, location: fix, fence: geofence, heartbeatAt: lastHeartbeatAt }).present;
  const stale = enabled && (!heartbeatIsFresh(lastHeartbeatAt, now) || !fix || now - fix.observedAt > PRESENCE_HEARTBEAT_TTL_MS || !present);
  return {
    enabled,
    background,
    restoring,
    batteryLevel,
    fresh: enabled && present && batteryAllowsNewWork(batteryLevel),
    stale,
    error,
    alerts,
    start,
    stop,
    refresh: send,
  };
}

export function RunnerPresenceCard({ activeRunId, controller }: { activeRunId: string | null; controller: PresenceController }) {
  const [consented, setConsented] = useState(false);
  const [backgroundWanted, setBackgroundWanted] = useState(false);
  const [batteryAlerted, setBatteryAlerted] = useState(false);
  const [presenceAlerted, setPresenceAlerted] = useState(false);
  const previousBattery = useRef<number | null>(null);

  useEffect(() => {
    const previous = previousBattery.current;
    if (activeRunId && batteryCrossedBelowMinimum(previous, controller.batteryLevel) && !batteryAlerted) {
      setBatteryAlerted(true);
      Alert.alert("Battery below 50%", "Recharge before new work. This Run stays assigned; Ops receives the server-confirmed risk alert.");
    }
    if (!activeRunId) setBatteryAlerted(false);
    previousBattery.current = controller.batteryLevel;
  }, [controller.batteryLevel, activeRunId, batteryAlerted]);

  useEffect(() => {
    if (activeRunId && controller.enabled && controller.stale && !presenceAlerted) {
      setPresenceAlerted(true);
      Alert.alert("Presence needs attention", "Restore GPS and connectivity. Your Run stays assigned; stale telemetry expires on the server for new work.");
    }
    if (controller.fresh || !activeRunId) setPresenceAlerted(false);
  }, [controller.enabled, controller.fresh, controller.stale, activeRunId, presenceAlerted]);

  return <Section title="Runner Presence">
    <Card>
      <Pill active={controller.fresh}>{controller.fresh ? "FRESH · NEW WORK AVAILABLE" : "NOT FRESH · NEW WORK BLOCKED"}</Pill>
      <KeyValue label="Battery" value={controller.batteryLevel === null ? "Reading required" : `${controller.batteryLevel}%`} />
      <KeyValue label="Background telemetry" value={controller.restoring ? "Checking…" : controller.background ? "Enabled" : "Off"} />
      {controller.alerts.map((alert) => <Text key={alert.id} style={s.body}>{alert.kind === "battery-below-50" ? "Battery risk reported" : "Presence risk reported"} · {new Date(alert.observedAt).toLocaleTimeString()}</Text>)}
      {controller.error ? <Text style={s.body}>{controller.error}</Text> : null}
      {controller.restoring ? <Text style={s.muted}>Restoring saved Presence…</Text> : !controller.enabled ? <>
        <Button title={consented ? "✓ Telemetry consent recorded" : "Consent to GPS, heartbeat and battery telemetry"} secondary onPress={() => setConsented((value) => !value)} />
        {consented ? <Text style={s.muted}>Consent {CONSENT_VERSION}: precise GPS, heartbeat, and battery are used for Runner availability and active-Run safety. Collection is best-effort; server expiry covers missing signals and geofence exit detection is not guaranteed.</Text> : null}
        {consented ? <Button title={backgroundWanted ? "✓ Include background telemetry" : "Include background telemetry (optional)"} secondary onPress={() => setBackgroundWanted((value) => !value)} /> : null}
        <Button title="Enable Presence" disabled={!consented} onPress={() => void controller.start(backgroundWanted)} />
      </> : <>
        <Button title="Refresh Presence" onPress={() => void controller.refresh()} />
        {!controller.background ? <Button title="Try background telemetry" secondary onPress={() => void controller.start(true)} /> : null}
        <Button title="Stop Presence and telemetry" secondary danger onPress={() => void controller.stop()} />
      </>}
    </Card>
  </Section>;
}
