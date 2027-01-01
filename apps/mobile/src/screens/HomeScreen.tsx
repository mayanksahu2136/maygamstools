import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { NativeStackScreenProps } from "@react-navigation/native-stack";
import { MOBILE_TOOLS } from "../config/tools";
import { ToolCard } from "../components/ToolCard";
import { getHealth } from "../services/apiClient";
import { AuthUser, getStoredUser } from "../services/authService";
import type { RootStackParamList } from "../navigation/AppNavigator";

type Props = NativeStackScreenProps<RootStackParamList, "Home">;

export function HomeScreen({ navigation }: Props) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const [backendStatus, setBackendStatus] = useState<string>("Checking shared /api/v1 backend...");

  useEffect(() => {
    const unsub = navigation.addListener("focus", () => {
      getStoredUser().then(setUser).catch(() => setUser(null));
    });
    return unsub;
  }, [navigation]);

  useEffect(() => {
    getHealth()
      .then((h) => {
        setAiReady(h.ai_container_enabled);
        setBackendStatus(`Connected to /api/${h.api_version} • AI worker: ${h.ai_container_enabled ? "ON" : "OFF"}`);
      })
      .catch(() => {
        setAiReady(null);
        setBackendStatus("Backend offline (set EXPO_PUBLIC_API_URL)");
      });
  }, []);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.topRow}>
        <View>
          <Text style={styles.brand}>MayGamsTools</Text>
          <Text style={styles.subtitle}>{backendStatus}</Text>
        </View>
        <Pressable style={styles.authBtn} onPress={() => navigation.navigate("Auth")}>
          <Text style={styles.authBtnText}>{user ? user.email.split("@")[0] : "Sign In"}</Text>
        </Pressable>
      </View>

      <Text style={styles.section}>Shared Tools (One Backend)</Text>

      {MOBILE_TOOLS.map((tool) => (
        <ToolCard
          key={tool.id}
          title={tool.name}
          description={tool.description}
          badge={tool.async ? (aiReady ? "AI Live" : "AI Optional") : tool.badge}
          onPress={() => navigation.navigate("Tool", { toolId: tool.id })}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#07070b" },
  content: { padding: 20, paddingBottom: 40 },
  topRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 24, gap: 12 },
  brand: { color: "#fff", fontSize: 26, fontWeight: "800" },
  subtitle: { color: "#a78bfa", fontSize: 12, marginTop: 4 },
  authBtn: {
    backgroundColor: "#1f1f2e",
    borderColor: "#4c1d95",
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  authBtnText: { color: "#ede9fe", fontWeight: "600", fontSize: 13 },
  section: { color: "#9ca3af", fontSize: 13, fontWeight: "600", textTransform: "uppercase", marginBottom: 12 },
});
