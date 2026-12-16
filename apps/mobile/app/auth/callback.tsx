import { useEffect } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { Text } from "react-native";
import { rememberNativeAuthCallback } from "../../src/api";
import { Card, Page, s } from "../../src/ui";

export default function NativeAuthCallback() {
  const params = useLocalSearchParams<{ request?: string; code?: string }>();

  useEffect(() => {
    if (typeof params.request === "string" && typeof params.code === "string") {
      rememberNativeAuthCallback({ requestId: params.request, code: params.code });
    }
    router.replace("/signin");
  }, [params.request, params.code]);

  return (
    <Page title="Completing sign-in">
      <Card><Text style={s.body}>Returning to secure sign-in…</Text></Card>
    </Page>
  );
}
