import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import "../src/features/runner/presence";
import { colors } from "../src/ui";

export default function RootLayout() {
  return <><StatusBar style="dark" /><Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }} /></>;
}
