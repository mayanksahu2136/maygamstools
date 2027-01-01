import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

interface Props {
  title: string;
  description: string;
  badge?: string;
  onPress: () => void;
}

export function ToolCard({ title, description, badge, onPress }: Props) {
  return (
    <Pressable style={({ pressed }) => [styles.card, pressed && styles.pressed]} onPress={onPress}>
      <View style={styles.header}>
        <Text style={styles.title}>{title}</Text>
        {badge ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{badge}</Text>
          </View>
        ) : null}
      </View>
      <Text style={styles.desc}>{description}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#14141d",
    borderColor: "#2a2a3d",
    borderWidth: 1,
    borderRadius: 18,
    padding: 16,
    marginBottom: 12,
  },
  pressed: { opacity: 0.85 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { color: "#ffffff", fontSize: 17, fontWeight: "700", flex: 1 },
  badge: {
    backgroundColor: "#2e1065",
    borderColor: "#7c3aed",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  badgeText: { color: "#ddd6fe", fontSize: 11, fontWeight: "600" },
  desc: { color: "#9ca3af", fontSize: 13, marginTop: 6, lineHeight: 19 },
});
