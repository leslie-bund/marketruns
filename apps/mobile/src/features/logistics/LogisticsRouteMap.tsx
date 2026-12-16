import { useEffect, useRef } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { colors, s } from "../../ui";
import { formatLogisticsRouteSummary, formatRouteDistance, formatRouteDuration, routeCoordinates, routeRegion } from "./logistics";
import type { LogisticsRoute } from "./types";

type MapsModule = typeof import("react-native-maps");

let maps: MapsModule | null = null;
if (Platform.OS !== "web") {
  try {
    maps = require("react-native-maps") as MapsModule;
  } catch {
    maps = null;
  }
}

export type LogisticsRouteMapProps = {
  route: LogisticsRoute;
  height?: number;
};

export function LogisticsRouteMap({ route, height = 220 }: LogisticsRouteMapProps) {
  const viewRef = useRef<InstanceType<MapsModule["default"]> | null>(null);
  const points = routeCoordinates(route);
  const pointsSignature = points.map((point) => `${point.latitude},${point.longitude}`).join("|");
  const summary = formatLogisticsRouteSummary(route);

  useEffect(() => {
    if (!maps || points.length === 0) return;
    viewRef.current?.fitToCoordinates(points, {
      edgePadding: { top: 48, right: 48, bottom: 48, left: 48 },
      animated: false,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.id, pointsSignature]);

  if (!maps) {
    return (
      <View
        style={[styles.fallback, { minHeight: height }]}
        accessible
        accessibilityRole="image"
        accessibilityLabel={summary}
      >
        <Text style={s.label}>{Platform.OS === "web" ? "Web route summary" : "Route summary"}</Text>
        <Text style={styles.fallbackRoute}>{route.origin.label} → {route.destination.label}</Text>
        <Text style={s.body}>{formatRouteDistance(route.distanceMeters)} · {formatRouteDuration(route.durationSeconds)}</Text>
        {route.stops.map((stop, index) => (
          <Text key={stop.id} style={s.body}>{index + 1}. {stop.label}</Text>
        ))}
        <Text style={s.muted}>Map preview unavailable. The ordered route remains available as text.</Text>
      </View>
    );
  }

  const MapView = maps.default;
  const Marker = maps.Marker;
  const Polyline = maps.Polyline;
  const initialRegion = routeRegion(points);

  return (
    <View
      style={[styles.frame, { height }]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={summary}
    >
      <MapView
        ref={viewRef}
        style={StyleSheet.absoluteFill}
        {...(initialRegion === null ? {} : { initialRegion })}
      >
        {route.geometry.length > 1 ? (
          <Polyline coordinates={[...route.geometry]} strokeColor={colors.green} strokeWidth={4} />
        ) : null}
        <Marker coordinate={route.origin.coordinate} title={`Origin · ${route.origin.label}`} pinColor={colors.green} />
        {route.stops.map((stop, index) => (
          <Marker
            key={stop.id}
            coordinate={stop.coordinate}
            title={`${index + 1} · ${stop.label}`}
            {...(stop.detail === undefined ? {} : { description: stop.detail })}
            pinColor={stop.completed ? colors.green : colors.orange}
          />
        ))}
        <Marker coordinate={route.destination.coordinate} title={`Destination · ${route.destination.label}`} pinColor="#2F5AC9" />
      </MapView>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    borderRadius: 18,
    overflow: "hidden",
    backgroundColor: "#E5EBE3",
  },
  fallback: {
    borderRadius: 18,
    backgroundColor: "#E5EBE3",
    padding: 16,
    gap: 8,
    justifyContent: "center",
  },
  fallbackRoute: {
    color: colors.ink,
    fontSize: 17,
    fontWeight: "700",
  },
});
