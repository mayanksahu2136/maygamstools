import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import { NativeStackScreenProps } from "@react-navigation/native-stack";
import { MOBILE_TOOLS } from "../config/tools";
import { StatusBanner, StepState } from "../components/StatusBanner";
import { apiJson, downloadAndShare, LocalFile, pollJobStatus, uploadFileToS3 } from "../services/apiClient";
import type { RootStackParamList } from "../navigation/AppNavigator";

type Props = NativeStackScreenProps<RootStackParamList, "Tool">;

interface OutputItem {
  filename: string;
  url: string;
}

export function ToolScreen({ route }: Props) {
  const tool = MOBILE_TOOLS.find((t) => t.id === route.params.toolId) ?? MOBILE_TOOLS[0];
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [status, setStatus] = useState<StepState>("idle");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState<number | undefined>(undefined);
  const [outputs, setOutputs] = useState<OutputItem[]>([]);

  // Shared parameters sent verbatim to /api/v1/*
  const [width, setWidth] = useState("1080");
  const [height, setHeight] = useState("1080");
  const [quality, setQuality] = useState("80");
  const [format, setFormat] = useState(tool.id === "image-converter" ? "webp" : tool.id === "pdf-to-images" ? "png" : "jpeg");
  const [upscaleFactor, setUpscaleFactor] = useState<2 | 4>(2);
  const [faceRestore, setFaceRestore] = useState(false);
  const [bgModel, setBgModel] = useState<"u2netp" | "isnet-general-use">("u2netp");

  const pickImages = async () => {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsMultipleSelection: Boolean(tool.multiple),
      quality: 1,
    });
    if (res.canceled) return;
    const picked: LocalFile[] = res.assets.map((a, i) => ({
      uri: a.uri,
      name: a.fileName || `image_${i + 1}.jpg`,
      mimeType: a.mimeType || "image/jpeg",
      size: a.fileSize ?? 0,
    }));
    setFiles(picked);
    setOutputs([]);
    setStatus("idle");
  };

  const capturePhoto = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      setStatus("failed");
      setMessage("Camera permission is required.");
      return;
    }
    const res = await ImagePicker.launchCameraAsync({ quality: 1 });
    if (res.canceled) return;
    const a = res.assets[0];
    setFiles([{ uri: a.uri, name: a.fileName || "camera.jpg", mimeType: a.mimeType || "image/jpeg", size: a.fileSize ?? 0 }]);
    setOutputs([]);
    setStatus("idle");
  };

  const pickDocument = async () => {
    const type =
      tool.category === "pdf"
        ? "application/pdf"
        : "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    const res = await DocumentPicker.getDocumentAsync({ type, copyToCacheDirectory: true });
    if (res.canceled) return;
    const a = res.assets[0];
    setFiles([{ uri: a.uri, name: a.name, mimeType: a.mimeType || type, size: a.size ?? 0 }]);
    setOutputs([]);
    setStatus("idle");
  };

  const runTool = async () => {
    if (files.length === 0) {
      setStatus("failed");
      setMessage("Please select a file first.");
      return;
    }
    try {
      setOutputs([]);
      setStatus("uploading");
      setMessage("Uploading securely to private S3...");
      setProgress(0);

      const keys: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const key = await uploadFileToS3(files[i], tool.category, (f) =>
          setProgress((i + f) / files.length)
        );
        keys.push(key);
      }

      setStatus("processing");
      setProgress(undefined);
      setMessage(`Calling ${tool.apiEndpoint}...`);

      if (tool.id === "image-to-pdf") {
        const data = await apiJson<{ filename: string; download_url: string }>(tool.apiEndpoint, {
          keys,
          filename: files[0].name,
          page_size: "a4",
          orientation: "auto",
        });
        setOutputs([{ filename: data.filename, url: data.download_url }]);
      } else if (tool.id === "pdf-to-images") {
        const data = await apiJson<{ images: { filename: string; download_url: string }[] }>(
          tool.apiEndpoint,
          { key: keys[0], filename: files[0].name, format, dpi: 150 }
        );
        setOutputs(data.images.map((im) => ({ filename: im.filename, url: im.download_url })));
      } else if (tool.id === "ppt-resizer") {
        const data = await apiJson<{ filename: string; download_url: string }>(tool.apiEndpoint, {
          key: keys[0],
          filename: files[0].name,
          width: Number(width) || 13.333,
          height: Number(height) || 7.5,
        });
        setOutputs([{ filename: data.filename, url: data.download_url }]);
      } else if (tool.id === "image-resizer") {
        const data = await apiJson<{ filename: string; download_url: string }>(tool.apiEndpoint, {
          key: keys[0],
          filename: files[0].name,
          resize_method: "dimensions",
          width: Number(width) || 1080,
          height: Number(height) || 1080,
          maintain_aspect_ratio: true,
          output_format: format,
          quality: Number(quality) || 85,
        });
        setOutputs([{ filename: data.filename, url: data.download_url }]);
      } else if (tool.id === "image-compressor") {
        const data = await apiJson<{ filename: string; download_url: string }>(tool.apiEndpoint, {
          key: keys[0],
          filename: files[0].name,
          output_format: format === "png" ? "webp" : format,
          quality: Number(quality) || 70,
        });
        setOutputs([{ filename: data.filename, url: data.download_url }]);
      } else if (tool.id === "image-converter") {
        const data = await apiJson<{ filename: string; download_url: string }>(tool.apiEndpoint, {
          key: keys[0],
          filename: files[0].name,
          output_format: format,
          quality: Number(quality) || 92,
        });
        setOutputs([{ filename: data.filename, url: data.download_url }]);
      } else if (tool.id === "background-remover" || tool.id === "photo-enhancer") {
        const payload =
          tool.id === "background-remover"
            ? { key: keys[0], filename: files[0].name, model: bgModel, bg_mode: "transparent", refine_edges: true }
            : { key: keys[0], filename: files[0].name, upscale_factor: upscaleFactor, face_restore: faceRestore };
        const queued = await apiJson<{ job_id: string }>(tool.apiEndpoint, payload);
        const done = await pollJobStatus(queued.job_id, (s) => {
          setMessage(s.message || `Status: ${s.status}`);
          if (typeof s.progress === "number") setProgress(s.progress / 100);
        });
        if (!done.download_url || !done.filename) throw new Error("Job completed without download URL");
        setOutputs([{ filename: done.filename, url: done.download_url }]);
      }

      setStatus("completed");
      setProgress(1);
      setMessage("Processing complete. Tap below to save or share.");
    } catch (err) {
      setStatus("failed");
      setProgress(undefined);
      setMessage(err instanceof Error ? err.message : "Processing failed");
    }
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.title}>{tool.name}</Text>
      <Text style={styles.desc}>{tool.description}</Text>

      <View style={styles.actions}>
        {tool.category === "image" ? (
          <>
            <Pressable style={styles.secondaryBtn} onPress={pickImages}>
              <Text style={styles.btnText}>{tool.multiple ? "Pick Images" : "Pick Image"}</Text>
            </Pressable>
            <Pressable style={styles.secondaryBtn} onPress={capturePhoto}>
              <Text style={styles.btnText}>Camera</Text>
            </Pressable>
          </>
        ) : (
          <Pressable style={styles.secondaryBtn} onPress={pickDocument}>
            <Text style={styles.btnText}>Pick {tool.category.toUpperCase()} File</Text>
          </Pressable>
        )}
      </View>

      {files.length > 0 ? (
        <Text style={styles.selected}>
          Selected: {files.map((f) => f.name).join(", ")}
        </Text>
      ) : null}

      {(tool.id === "image-resizer" || tool.id === "ppt-resizer") ? (
        <View style={styles.row}>
          <View style={styles.field}>
            <Text style={styles.label}>{tool.id === "ppt-resizer" ? "Width (in)" : "Width (px)"}</Text>
            <TextInput style={styles.input} keyboardType="numeric" value={width} onChangeText={setWidth} />
          </View>
          <View style={styles.field}>
            <Text style={styles.label}>{tool.id === "ppt-resizer" ? "Height (in)" : "Height (px)"}</Text>
            <TextInput style={styles.input} keyboardType="numeric" value={height} onChangeText={setHeight} />
          </View>
        </View>
      ) : null}

      {(tool.id === "image-resizer" || tool.id === "image-compressor" || tool.id === "image-converter" || tool.id === "pdf-to-images") ? (
        <View style={styles.row}>
          <View style={styles.field}>
            <Text style={styles.label}>Format (jpeg/png/webp)</Text>
            <TextInput style={styles.input} autoCapitalize="none" value={format} onChangeText={setFormat} />
          </View>
          {tool.id !== "pdf-to-images" ? (
            <View style={styles.field}>
              <Text style={styles.label}>Quality (10-100)</Text>
              <TextInput style={styles.input} keyboardType="numeric" value={quality} onChangeText={setQuality} />
            </View>
          ) : null}
        </View>
      ) : null}

      {tool.id === "background-remover" ? (
        <View style={styles.row}>
          <Pressable style={[styles.chip, bgModel === "u2netp" && styles.chipActive]} onPress={() => setBgModel("u2netp")}>
            <Text style={styles.btnText}>U2NetP (Fast)</Text>
          </Pressable>
          <Pressable style={[styles.chip, bgModel === "isnet-general-use" && styles.chipActive]} onPress={() => setBgModel("isnet-general-use")}>
            <Text style={styles.btnText}>ISNet (Edges)</Text>
          </Pressable>
        </View>
      ) : null}

      {tool.id === "photo-enhancer" ? (
        <View style={styles.block}>
          <View style={styles.row}>
            <Pressable style={[styles.chip, upscaleFactor === 2 && styles.chipActive]} onPress={() => setUpscaleFactor(2)}>
              <Text style={styles.btnText}>2x AI Upscale</Text>
            </Pressable>
            <Pressable style={[styles.chip, upscaleFactor === 4 && styles.chipActive]} onPress={() => setUpscaleFactor(4)}>
              <Text style={styles.btnText}>4x AI Upscale</Text>
            </Pressable>
          </View>
          <View style={styles.switchRow}>
            <Text style={styles.label}>GFPGAN v1.4 Face Restoration</Text>
            <Switch value={faceRestore} onValueChange={setFaceRestore} />
          </View>
        </View>
      ) : null}

      <Pressable
        style={[styles.primaryBtn, (status === "uploading" || status === "processing") && styles.disabled]}
        disabled={status === "uploading" || status === "processing"}
        onPress={runTool}
      >
        <Text style={styles.primaryBtnText}>Run {tool.name}</Text>
      </Pressable>

      <StatusBanner status={status} message={message} progress={progress} />

      {outputs.map((item) => (
        <Pressable
          key={item.url}
          style={styles.downloadBtn}
          onPress={() => downloadAndShare(item.url, item.filename).catch((e) => setMessage(String(e)))}
        >
          <Text style={styles.primaryBtnText}>Save / Share {item.filename}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#07070b" },
  content: { padding: 20, paddingBottom: 48 },
  title: { color: "#fff", fontSize: 24, fontWeight: "800" },
  desc: { color: "#9ca3af", fontSize: 14, marginTop: 6, marginBottom: 20 },
  actions: { flexDirection: "row", gap: 10 },
  secondaryBtn: { flex: 1, backgroundColor: "#1f1f2e", borderColor: "#3f3f5a", borderWidth: 1, padding: 14, borderRadius: 14, alignItems: "center" },
  btnText: { color: "#fff", fontWeight: "600" },
  selected: { color: "#c4b5fd", fontSize: 12, marginTop: 10 },
  row: { flexDirection: "row", gap: 10, marginTop: 16 },
  block: { marginTop: 4 },
  field: { flex: 1 },
  label: { color: "#9ca3af", fontSize: 12, marginBottom: 6 },
  input: { backgroundColor: "#14141d", borderColor: "#2a2a3d", borderWidth: 1, color: "#fff", borderRadius: 12, padding: 12 },
  chip: { flex: 1, backgroundColor: "#14141d", borderColor: "#2a2a3d", borderWidth: 1, padding: 12, borderRadius: 12, alignItems: "center" },
  chipActive: { borderColor: "#a855f7", backgroundColor: "#2e1065" },
  switchRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 14 },
  primaryBtn: { marginTop: 22, backgroundColor: "#7c3aed", padding: 16, borderRadius: 14, alignItems: "center" },
  disabled: { opacity: 0.5 },
  primaryBtnText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  downloadBtn: { marginTop: 12, backgroundColor: "#16a34a", padding: 14, borderRadius: 14, alignItems: "center" },
});
