import React from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

export type StepState = "idle" | "uploading" | "processing" | "completed" | "failed";

interface Props {
  status: StepState;
  message?: string;
  progress?: number;
}

export function StatusBanner({ status, message, progress }: Props) {
  if (status === "idle") return null;

  const isBusy = status === "uploading" || status === "processing";
  const color =
    status === "completed" ? "#166534" : status === "failed" ? "#7f1d1d" : "#3b0764";
  const border =
    status === "completed" ? "#22c55e" : status === "failed" ? "#ef4444" : "#a855f7";

  return (
    <View style={[styles.box, { backgroundColor: color, borderColor: border }]}>
      <View style={styles.row}>
        {isBusy ? <ActivityIndicator color="#fff" size="small" style={styles.spinner} /> : null}
        <Text style={styles.label}>{status.toUpperCase()}</Text>
        {typeof progress === "number" ? (
          <Text style={styles.pct}>{Math.round(progress * 100)}%</Text>
        ) : null}
      </View>
      {message ? <Text style={styles.msg}>{message}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 14, padding: 14, marginTop: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  spinner: { marginRight: 4 },
  label: { color: "#fff", fontWeight: "700", fontSize: 13 },
  pct: { color: "#e5e7eb", fontSize: 12, marginLeft: "auto" },
  msg: { color: "#e5e7eb", fontSize: 13, marginTop: 6 },
});
