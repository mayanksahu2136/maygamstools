import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowLeft, FaDownload, FaExclamationTriangle, FaImage } from "react-icons/fa";
import { FaWandMagicSparkles } from "react-icons/fa6";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import StatusSteps from "../components/StatusSteps";
import { IS_AWS } from "../config";
import {
  apiJson,
  getBackendHealth,
  pollJobStatus,
  uploadFileToS3,
} from "../utils/apiClient";
import {
  MAX_IMAGE_SIZE,
  formatBytes,
  getBaseName,
  getExtension,
  upscaleImageStandardClient,
} from "../utils/fileProcessors";

const ALLOWED_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export default function PhotoEnhancer() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [upscaleFactor, setUpscaleFactor] = useState("2");
  const [faceRestore, setFaceRestore] = useState(false);
  const [denoise, setDenoise] = useState(0);
  const [sharpness, setSharpness] = useState(0);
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

  useEffect(() => {
    return () => {
      if (result?.isBlobUrl && result.url) URL.revokeObjectURL(result.url);
    };
  }, [result]);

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
    if (result?.isBlobUrl && result.url) URL.revokeObjectURL(result.url);
    setSelectedFile(file);
    setPreview(URL.createObjectURL(file));
    setResult(null);
    setStatus("idle");
    setStatusMsg("");
  };

  const handleEnhance = async () => {
    if (!selectedFile) {
      toast.error("Please select an image");
      return;
    }

    try {
      if (result?.isBlobUrl && result.url) URL.revokeObjectURL(result.url);
      setResult(null);

      if (IS_AWS) {
        if (aiAvailable === false) {
          throw new Error(
            "Real-ESRGAN & GFPGAN AI container is currently disabled (EnableAiContainer=false) to protect AWS Free Plan limits. No image was uploaded or faked."
          );
        }
        setStatus("uploading");
        setStatusMsg("Uploading photo to private S3 storage...");
        const key = await uploadFileToS3(selectedFile, "image");

        setStatus("processing");
        setStatusMsg("Dispatching Real-ESRGAN ONNX job on AWS Lambda...");
        const start = await apiJson("/ai/enhance-photo", {
          key,
          filename: selectedFile.name,
          upscale_factor: Number(upscaleFactor),
          face_restore: faceRestore,
          denoise: Number(denoise),
          sharpness: Number(sharpness),
        });

        const done = await pollJobStatus(start.job_id, (prog) => {
          setStatusMsg(prog.message || `Processing (${prog.progress || 50}%)...`);
        });

        setResult({
          url: done.download_url,
          filename: done.filename,
          isBlobUrl: false,
          originalWidth: done.original_width,
          originalHeight: done.original_height,
          outputWidth: done.output_width,
          outputHeight: done.output_height,
          sizeBytes: done.size_bytes,
          model: done.model,
          facesRestored: done.faces_restored,
        });
        setStatus("completed");
        setStatusMsg(
          `Enhanced via ${done.model} (${done.output_width}×${done.output_height}).`
        );
        toast.success("Photo enhanced successfully!");
      } else {
        setStatus("processing");
        setStatusMsg("Running standard non-AI Canvas upscale...");
        const out = await upscaleImageStandardClient(
          selectedFile,
          Number(upscaleFactor)
        );
        const url = URL.createObjectURL(out.blob);
        setResult({
          url,
          filename: `${getBaseName(selectedFile.name, "image")}_upscaled_${upscaleFactor}x.png`,
          isBlobUrl: true,
          originalWidth: out.originalWidth,
          originalHeight: out.originalHeight,
          outputWidth: out.outputWidth,
          outputHeight: out.outputHeight,
          sizeBytes: out.sizeBytes,
          model: "Canvas Standard Upscale (Non-AI)",
        });
        setStatus("completed");
        setStatusMsg(
          `Standard non-AI upscale complete (${out.outputWidth}×${out.outputHeight}).`
        );
        toast.success("Standard non-AI upscale complete");
      }
    } catch (error) {
      console.error(error);
      setStatus("failed");
      setStatusMsg(error.message || "Enhancement failed");
      toast.error(error.message || "Enhancement failed");
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-black via-gray-900 to-purple-950 text-white px-4 py-12">
      <div className="max-w-6xl mx-auto">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-gray-400 hover:text-white mb-6 transition"
        >
          <FaArrowLeft />
          Back to Tools
        </Link>

        <h1 className="text-4xl font-bold text-center mb-3">
          AI Photo Enhancer
        </h1>

        <p className="text-center text-gray-400 mb-6">
          {IS_AWS
            ? "Real-ESRGAN ONNX tiled 2x/4x upscaling with optional GFPGAN v1.4 face restoration, denoising, and sharpening."
            : "Status: Partially Working on Cloudflare Free Plan (Standard Non-AI Upscale Only)"}
        </p>

        {(!IS_AWS || aiAvailable === false) && (
          <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-2xl p-5 mb-8 flex items-start gap-4">
            <FaExclamationTriangle className="text-yellow-400 text-2xl shrink-0 mt-1" />
            <div className="text-sm text-yellow-100 space-y-1">
              <p className="font-bold text-base text-yellow-300">
                {IS_AWS
                  ? "Real-ESRGAN & GFPGAN AI Container Is Disabled (Free Plan Safety)"
                  : "Real-ESRGAN & GFPGAN Are Not Supported on Cloudflare Free Plan"}
              </p>
              <p>
                {IS_AWS ? (
                  <>
                    The optional ONNX Runtime CPU Lambda container (
                    <code>EnableAiContainer=false</code>) is not enabled in this
                    deployment to avoid private ECR storage charges. No fake AI
                    enhancement is returned.
                  </>
                ) : (
                  <>
                    Neural super-resolution and face restoration require the AWS
                    Lambda ONNX container backend (ready under{" "}
                    <code>aws-backend/ai/</code>). On Cloudflare Free, only{" "}
                    <strong>standard non-AI 2x/4x upscaling</strong> is
                    available.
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
                alt="Preview"
                className="max-h-80 rounded-2xl object-contain"
              />
            ) : (
              <div className="text-center">
                <FaImage className="text-6xl mx-auto mb-4 text-purple-400" />
                <h2 className="text-2xl font-bold mb-2">Upload Photo</h2>
                <p className="text-gray-400">JPG, PNG, WebP (max 20 MB)</p>
              </div>
            )}
          </label>

          <div className="grid md:grid-cols-2 gap-6 mt-8">
            <div className="bg-black/30 p-5 rounded-2xl border border-white/10 space-y-5">
              <h3 className="font-bold text-lg">Enhancement Settings</h3>

              <label
                className={`flex items-center justify-between ${
                  IS_AWS && aiAvailable ? "cursor-pointer" : "opacity-60 cursor-not-allowed"
                }`}
              >
                <span>
                  Face Restoration (GFPGAN v1.4
                  {IS_AWS && aiAvailable ? "" : " — Unavailable"})
                </span>
                <input
                  type="checkbox"
                  checked={IS_AWS && aiAvailable ? faceRestore : false}
                  disabled={!IS_AWS || !aiAvailable}
                  onChange={(e) => setFaceRestore(e.target.checked)}
                  className="w-5 h-5 accent-purple-500"
                />
              </label>

              <div>
                <label className="block mb-2 text-sm text-gray-300">
                  Upscale Factor
                </label>
                <select
                  value={upscaleFactor}
                  onChange={(e) => setUpscaleFactor(e.target.value)}
                  className="w-full bg-black/40 border border-white/10 rounded-xl p-3"
                >
                  <option value="2">2x Upscale</option>
                  <option value="4">4x Upscale</option>
                </select>
              </div>

              {IS_AWS && (
                <>
                  <div>
                    <label className="block text-sm text-gray-300 mb-1">
                      Noise Reduction: {Math.round(denoise * 100)}%
                    </label>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.1"
                      value={denoise}
                      onChange={(e) => setDenoise(Number(e.target.value))}
                      className="w-full accent-purple-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm text-gray-300 mb-1">
                      Sharpness Boost: {Math.round(sharpness * 100)}%
                    </label>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.1"
                      value={sharpness}
                      onChange={(e) => setSharpness(Number(e.target.value))}
                      className="w-full accent-purple-500"
                    />
                  </div>
                </>
              )}
            </div>

            <div className="bg-gradient-to-r from-purple-600/20 to-pink-600/20 p-5 rounded-2xl border border-white/10">
              <div className="flex items-center gap-3 mb-3">
                <FaWandMagicSparkles />
                <h3 className="font-bold text-lg">Processing Details</h3>
              </div>

              {IS_AWS ? (
                <ul className="space-y-2 text-gray-200 text-sm">
                  <li>✓ Real-ESRGAN x4plus ONNX (CPU tiled for RAM safety)</li>
                  <li>✓ Optional GFPGAN v1.4 ONNX face restoration</li>
                  <li>✓ Bilateral noise reduction</li>
                  <li>✓ Unsharp mask detail sharpening</li>
                  <li>• Max 4 MP input image for CPU Lambda reliability</li>
                </ul>
              ) : (
                <ul className="space-y-2 text-gray-300 text-sm">
                  <li className="text-green-400">
                    ✓ Standard 2x / 4x Browser Upscaling (Non-AI PNG)
                  </li>
                  <li className="text-red-400">
                    ✗ Real-ESRGAN AI Upscaling (Requires AWS ONNX Container)
                  </li>
                  <li className="text-red-400">
                    ✗ GFPGAN Face Restoration (Requires AWS ONNX Container)
                  </li>
                </ul>
              )}
            </div>
          </div>

          <button
            onClick={handleEnhance}
            disabled={status === "uploading" || status === "processing" || !selectedFile}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg hover:opacity-90 transition flex items-center justify-center gap-3 disabled:opacity-50"
          >
            {status === "uploading" || status === "processing" ? (
              <>
                <ClipLoader color="#ffffff" size={22} />
                <span>{status === "uploading" ? "Uploading..." : "Enhancing..."}</span>
              </>
            ) : IS_AWS ? (
              "Enhance Photo"
            ) : (
              "Upscale Image (Standard Non-AI)"
            )}
          </button>

          <StatusSteps status={status} message={statusMsg} />

          {result && (
            <div className="mt-8 pt-6 border-t border-white/10">
              <div className="grid md:grid-cols-2 gap-6">
                <div className="bg-black/30 border border-white/10 rounded-2xl p-4">
                  <h3 className="font-bold mb-2">Original Photo</h3>
                  <img
                    src={preview}
                    alt="Original"
                    className="rounded-xl w-full max-h-80 object-contain"
                  />
                  <p className="text-xs text-gray-400 mt-3">
                    {result.originalWidth}×{result.originalHeight} px
                  </p>
                </div>

                <div className="bg-black/30 border border-purple-500/40 rounded-2xl p-4">
                  <h3 className="font-bold mb-2">{result.model}</h3>
                  <img
                    src={result.url}
                    alt="Enhanced"
                    className="rounded-xl w-full max-h-80 object-contain"
                  />
                  <p className="text-xs text-gray-300 mt-3">
                    {result.outputWidth}×{result.outputHeight} px •{" "}
                    {formatBytes(result.sizeBytes)}
                    {typeof result.facesRestored === "number"
                      ? ` • ${result.facesRestored} face(s) restored`
                      : ""}
                  </p>
                </div>
              </div>

              <a
                href={result.url}
                download={result.filename}
                className="w-full mt-6 bg-green-600 hover:bg-green-700 py-4 rounded-2xl font-bold text-lg transition flex items-center justify-center gap-3"
              >
                <FaDownload />
                Download Enhanced PNG
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
