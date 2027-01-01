import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowLeft, FaDownload, FaExclamationTriangle, FaImage } from "react-icons/fa";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import StatusSteps from "../components/StatusSteps";
import { IS_AWS } from "../config";
import {
  apiFetch,
  apiJson,
  getBackendHealth,
  parseApiError,
  pollJobStatus,
  uploadFileToS3,
} from "../utils/apiClient";
import { MAX_IMAGE_SIZE, formatBytes, getExtension } from "../utils/fileProcessors";

const ALLOWED_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export default function BackgroundRemover() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [bgMode, setBgMode] = useState("transparent");
  const [bgColor, setBgColor] = useState("#00c896");
  const [model, setModel] = useState("u2netp");
  const [status, setStatus] = useState("idle");
  const [statusMsg, setStatusMsg] = useState("");
  const [result, setResult] = useState(null);
  const [aiAvailable, setAiAvailable] = useState(!IS_AWS ? false : null);

  useEffect(() => {
    if (!IS_AWS) return undefined;
    let active = true;
    getBackendHealth()
      .then((health) => {
        if (active) setAiAvailable(Boolean(health?.ai_container_enabled));
      })
      .catch(() => {
        if (active) setAiAvailable(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_EXTS.includes(getExtension(file.name))) {
      toast.error("Only JPG, PNG and WebP files are supported");
      e.target.value = "";
      return;
    }
    if (file.size > MAX_IMAGE_SIZE) {
      toast.error("Maximum file size is 20MB");
      e.target.value = "";
      return;
    }

    if (preview) URL.revokeObjectURL(preview);
    setSelectedFile(file);
    setPreview(URL.createObjectURL(file));
    setResult(null);
    setStatus("idle");
    setStatusMsg("");
  };

  const handleRemoveBg = async () => {
    if (!selectedFile) {
      toast.error("Please select an image");
      return;
    }

    try {
      setResult(null);

      if (IS_AWS) {
        if (aiAvailable === false) {
          throw new Error(
            "AI Background Removal is currently disabled on this AWS deployment (EnableAiContainer=false) to protect Free Plan limits. No image was uploaded or modified."
          );
        }
        setStatus("uploading");
        setStatusMsg("Uploading image to private S3 storage...");
        const key = await uploadFileToS3(selectedFile, "image");

        setStatus("processing");
        setStatusMsg("Dispatching ONNX segmentation job on AWS Lambda...");
        const start = await apiJson("/ai/remove-background", {
          key,
          filename: selectedFile.name,
          bg_mode: bgMode,
          bg_color: bgColor,
          model,
        });

        const done = await pollJobStatus(start.job_id, (prog) => {
          setStatusMsg(prog.message || `Processing (${prog.progress || 50}%)...`);
        });

        setResult({
          url: done.download_url,
          filename: done.filename,
          model: done.model,
          sizeBytes: done.size_bytes,
          width: done.width,
          height: done.height,
        });
        setStatus("completed");
        setStatusMsg(`Background removed using ${done.model}.`);
        toast.success("Background removed successfully!");
      } else {
        setStatus("processing");
        setStatusMsg("Checking API availability...");
        const formData = new FormData();
        formData.append("file", selectedFile);
        const response = await apiFetch("/remove-background", { method: "POST", body: formData });
        if (!response.ok) {
          throw new Error(
            await parseApiError(response, "Background removal is not supported on Cloudflare Free Plan.")
          );
        }
      }
    } catch (error) {
      console.error(error);
      setStatus("failed");
      setStatusMsg(error.message || "Background removal failed");
      toast.error(error.message || "Background removal failed");
    }
  };

  const previewBackdrop =
    bgMode === "transparent"
      ? {
          backgroundImage:
            "linear-gradient(45deg, #d1d5db 25%, transparent 25%), linear-gradient(-45deg, #d1d5db 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #d1d5db 75%), linear-gradient(-45deg, transparent 75%, #d1d5db 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
          backgroundColor: "#f3f4f6",
        }
      : { backgroundColor: bgMode === "white" ? "#ffffff" : bgColor };

  return (
    <div className="min-h-screen bg-gradient-to-br from-black via-gray-900 to-purple-950 text-white px-4 py-12">
      <div className="max-w-5xl mx-auto">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-gray-400 hover:text-white mb-6 transition"
        >
          <FaArrowLeft />
          Back to Tools
        </Link>

        <h1 className="text-4xl font-bold text-center mb-3">
          Background Remover
        </h1>

        <p className="text-center text-gray-400 mb-6">
          ONNX Runtime segmentation (U2Netp / ISNet) with transparent PNG, white, or custom background output.
        </p>

        {(!IS_AWS || aiAvailable === false) && (
          <div className="bg-red-500/10 border border-red-500/30 rounded-2xl p-5 mb-8 flex items-start gap-4">
            <FaExclamationTriangle className="text-red-400 text-2xl shrink-0 mt-1" />
            <div className="text-sm text-red-100 space-y-1">
              <p className="font-bold text-base text-red-300">
                {IS_AWS
                  ? "AI Background Removal Is Disabled (Free Plan Safety)"
                  : "Not Supported on Cloudflare Free Plan"}
              </p>
              <p>
                {IS_AWS ? (
                  <>
                    The optional ONNX Runtime Lambda container (<code>u2netp</code> /{" "}
                    <code>isnet-general-use</code>) is currently disabled (
                    <code>EnableAiContainer=false</code>) to avoid private ECR
                    storage charges. No fake result is returned.
                  </>
                ) : (
                  <>
                    Running <code>rembg</code> / ONNX Runtime requires more than
                    Cloudflare Workers Free limits (10 ms CPU, 128 MB RAM, 64 MiB
                    bundle). The AWS Lambda ONNX container backend (ready under{" "}
                    <code>aws-backend/ai/</code>) enables this feature once
                    deployed and explicitly approved.
                  </>
                )}
              </p>
            </div>
          </div>
        )}

        <div className="bg-white/5 border border-white/10 rounded-3xl p-6 md:p-8">
          <label
            htmlFor="imageUpload"
            className="border-2 border-dashed border-white/20 rounded-3xl p-10 flex flex-col items-center justify-center cursor-pointer hover:bg-white/5 transition"
          >
            <input
              id="imageUpload"
              type="file"
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleFileChange}
            />

            {preview ? (
              <img
                src={preview}
                alt="preview"
                className="max-h-80 rounded-2xl object-contain"
              />
            ) : (
              <div className="text-center">
                <FaImage className="text-6xl mx-auto mb-4 text-purple-400" />
                <h2 className="text-2xl font-bold mb-2">Upload Image</h2>
                <p className="text-gray-400">JPG, PNG, WebP (max 20 MB)</p>
              </div>
            )}
          </label>

          {/* Background & Model Controls */}
          <div className="grid md:grid-cols-2 gap-6 mt-8">
            <div className="bg-black/30 border border-white/10 rounded-2xl p-5">
              <h3 className="font-bold mb-4">Output Background</h3>
              <div className="flex flex-wrap gap-3">
                {[
                  { id: "transparent", label: "Transparent PNG" },
                  { id: "white", label: "White" },
                  { id: "custom", label: "Custom Color" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setBgMode(opt.id)}
                    className={`px-4 py-2 rounded-xl text-sm border transition ${
                      bgMode === opt.id
                        ? "bg-purple-600 border-purple-400"
                        : "bg-black/30 border-white/10 text-gray-300"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {bgMode === "custom" && (
                <div className="flex items-center gap-3 mt-4">
                  <input
                    type="color"
                    value={bgColor}
                    onChange={(e) => setBgColor(e.target.value)}
                    className="h-10 w-14 rounded cursor-pointer bg-transparent"
                  />
                  <input
                    type="text"
                    value={bgColor}
                    onChange={(e) => setBgColor(e.target.value)}
                    className="bg-black/40 border border-white/10 px-3 py-2 rounded-xl text-sm w-32"
                  />
                </div>
              )}
            </div>

            <div className="bg-black/30 border border-white/10 rounded-2xl p-5">
              <h3 className="font-bold mb-4">Segmentation Model (ONNX CPU)</h3>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full bg-black/40 border border-white/10 p-3 rounded-xl"
              >
                <option value="u2netp">U2Netp (4.7 MB — Fast, Free-Tier Friendly)</option>
                <option value="isnet-general-use">ISNet General Use (176 MB — Higher Edge/Hair Detail)</option>
              </select>
            </div>
          </div>

          <button
            onClick={handleRemoveBg}
            disabled={status === "uploading" || status === "processing" || !selectedFile}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg hover:opacity-90 transition flex items-center justify-center gap-3 disabled:opacity-50"
          >
            {status === "uploading" || status === "processing" ? (
              <>
                <ClipLoader color="#fff" size={22} />
                <span>{status === "uploading" ? "Uploading..." : "Removing Background..."}</span>
              </>
            ) : IS_AWS ? (
              "Remove Background"
            ) : (
              "Check Free Plan API Status"
            )}
          </button>

          <StatusSteps status={status} message={statusMsg} />

          {result && (
            <div className="mt-8 pt-6 border-t border-white/10">
              <div className="grid md:grid-cols-2 gap-6">
                <div className="bg-black/30 border border-white/10 rounded-2xl p-4">
                  <h3 className="font-bold mb-2">Original</h3>
                  <img
                    src={preview}
                    alt="Original"
                    className="rounded-xl w-full max-h-80 object-contain"
                  />
                </div>
                <div className="bg-black/30 border border-purple-500/40 rounded-2xl p-4">
                  <h3 className="font-bold mb-2">
                    Result ({result.model})
                  </h3>
                  <div className="rounded-xl overflow-hidden" style={previewBackdrop}>
                    <img
                      src={result.url}
                      alt="Background removed"
                      className="w-full max-h-80 object-contain"
                    />
                  </div>
                  <p className="text-xs text-gray-300 mt-3">
                    {result.width}×{result.height} px • {formatBytes(result.sizeBytes)}
                  </p>
                </div>
              </div>

              <a
                href={result.url}
                download={result.filename}
                className="w-full mt-6 bg-green-600 hover:bg-green-700 py-4 rounded-2xl font-bold text-lg transition flex items-center justify-center gap-3"
              >
                <FaDownload />
                Download PNG
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
