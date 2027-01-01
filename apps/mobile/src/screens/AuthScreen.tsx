import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { AuthUser, clearSession, getStoredUser, login, register } from "../services/authService";

export function AuthScreen() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"login" | "register">("login");
  const [message, setMessage] = useState("");

  useEffect(() => {
    getStoredUser().then(setUser).catch(() => {});
  }, []);

  const submit = async () => {
    try {
      setMessage("Connecting to /api/v1/auth...");
      const session = mode === "login" ? await login(email, password) : await register(email, password);
      setUser(session.user);
      setMessage("Signed in securely with Expo SecureStore.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Auth error");
    }
  };

  const signOut = async () => {
    await clearSession();
    setUser(null);
    setMessage("Signed out.");
  };

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Account</Text>
      <Text style={styles.desc}>
        Uses the shared JWT access/refresh API (/api/v1/auth/*) stored in hardware-backed SecureStore.
      </Text>

      {user ? (
        <View style={styles.card}>
          <Text style={styles.userEmail}>{user.email}</Text>
          <Pressable style={styles.logoutBtn} onPress={signOut}>
            <Text style={styles.btnText}>Sign Out</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.card}>
          <TextInput
            style={styles.input}
            placeholder="Email"
            placeholderTextColor="#6b7280"
            autoCapitalize="none"
            keyboardType="email-address"
            value={email}
            onChangeText={setEmail}
          />
          <TextInput
            style={styles.input}
            placeholder="Password (min 8 chars)"
            placeholderTextColor="#6b7280"
            secureTextEntry
            value={password}
            onChangeText={setPassword}
          />
          <Pressable style={styles.primaryBtn} onPress={submit}>
            <Text style={styles.btnText}>{mode === "login" ? "Sign In" : "Create Account"}</Text>
          </Pressable>
          <Pressable onPress={() => setMode(mode === "login" ? "register" : "login")}>
            <Text style={styles.toggle}>
              {mode === "login" ? "Need an account? Register" : "Already have an account? Sign In"}
            </Text>
          </Pressable>
        </View>
      )}
      {message ? <Text style={styles.msg}>{message}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#07070b", padding: 20 },
  title: { color: "#fff", fontSize: 24, fontWeight: "800" },
  desc: { color: "#9ca3af", fontSize: 13, marginTop: 6, marginBottom: 20 },
  card: { backgroundColor: "#14141d", borderColor: "#2a2a3d", borderWidth: 1, borderRadius: 16, padding: 16, gap: 12 },
  input: { backgroundColor: "#0b0b12", borderColor: "#2a2a3d", borderWidth: 1, color: "#fff", borderRadius: 12, padding: 12 },
  primaryBtn: { backgroundColor: "#7c3aed", padding: 14, borderRadius: 12, alignItems: "center" },
  logoutBtn: { backgroundColor: "#dc2626", padding: 14, borderRadius: 12, alignItems: "center", marginTop: 8 },
  btnText: { color: "#fff", fontWeight: "700" },
  toggle: { color: "#c4b5fd", textAlign: "center", marginTop: 6, fontSize: 13 },
  userEmail: { color: "#fff", fontSize: 16, fontWeight: "600" },
  msg: { color: "#d1d5db", marginTop: 14, fontSize: 13 },
});
