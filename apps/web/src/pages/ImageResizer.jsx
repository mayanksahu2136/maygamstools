import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowLeft, FaDownload, FaImage, FaLock, FaUnlock } from "react-icons/fa";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import StatusSteps from "../components/StatusSteps";
import { IS_AWS } from "../config";
import { apiJson, uploadFileToS3 } from "../utils/apiClient";
import {
  MAX_IMAGE_SIZE,
  SOCIAL_PRESETS,
  formatBytes,
  getBaseName,
  getExtension,
  loadHtmlImage,
  resizeImageClient,
} from "../utils/fileProcessors";

const ALLOWED_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export default function ImageResizer() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [origDims, setOrigDims] = useState(null);

  const [resizeMethod, setResizeMethod] = useState("dimensions");
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState("");
  const [maintainAspect, setMaintainAspect] = useState(true);
  const [percentage, setPercentage] = useState("50");
  const [preset, setPreset] = useState("instagram_post");
  const [targetSize, setTargetSize] = useState("200");
  const [sizeUnit, setSizeUnit] = useState("KB");

  const [outputFormat, setOutputFormat] = useState("jpeg");
  const [quality, setQuality] = useState(90);
  const [compress, setCompress] = useState(false);

  const [status, setStatus] = useState("idle");
  const [statusMsg, setStatusMsg] = useState("");
  const [result, setResult] = useState(null);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  useEffect(() => {
    return () => {
      if (result?.previewUrl && result.isBlobUrl) {
        URL.revokeObjectURL(result.previewUrl);
      }
    };
  }, [result]);

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_EXTS.includes(getExtension(file.name))) {
      toast.error("Only JPG, JPEG, PNG and WebP files are supported");
      e.target.value = "";
      return;
    }
    if (file.size > MAX_IMAGE_SIZE) {
      toast.error("Maximum file size is 20MB");
      e.target.value = "";
      return;
    }

    if (preview) URL.revokeObjectURL(preview);
    if (result?.isBlobUrl && result.previewUrl) URL.revokeObjectURL(result.previewUrl);

    setSelectedFile(file);
    setPreview(URL.createObjectURL(file));
    setResult(null);
    setStatus("idle");
    setStatusMsg("");

    try {
      const img = await loadHtmlImage(file);
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      setOrigDims({ width: w, height: h });
      setWidth(String(w));
      setHeight(String(h));
    } catch {
      setOrigDims(null);
    }
  };

  const handleWidthChange = (val) => {
    setWidth(val);
    if (maintainAspect && origDims && val && Number(val) > 0) {
      const computed = Math.max(1, Math.round((Number(val) * origDims.height) / origDims.width));
      setHeight(String(computed));
    }
  };

  const handleHeightChange = (val) => {
    setHeight(val);
    if (maintainAspect && origDims && val && Number(val) > 0) {
      const computed = Math.max(1, Math.round((Number(val) * origDims.width) / origDims.height));
      setWidth(String(computed));
    }
  };

  const handleResize = async () => {
    if (!selectedFile) {
      toast.error("Please select an image");
      return;
    }

    const effectiveQuality = compress ? Math.min(quality, 75) : quality;

    try {
      if (result?.isBlobUrl && result.previewUrl) URL.revokeObjectURL(result.previewUrl);
      setResult(null);

      if (IS_AWS) {
        setStatus("uploading");
        setStatusMsg("Uploading image to private S3 storage...");
        const key = await uploadFileToS3(selectedFile, "image");

        setStatus("processing");
        setStatusMsg("Resizing and encoding image on AWS Lambda...");
        const data = await apiJson("/images/resize", {
          key,
          filename: selectedFile.name,
          resize_method: resizeMethod,
          width: width ? Number(width) : null,
          height: height ? Number(height) : null,
          percentage: Number(percentage),
          preset,
          maintain_aspect_ratio: maintainAspect,
          target_size: targetSize ? Number(targetSize) : null,
          unit: sizeUnit,
          output_format: outputFormat,
          quality: effectiveQuality,
          compress,
        });

        setResult({
          previewUrl: data.download_url,
          downloadUrl: data.download_url,
          filename: data.filename,
          isBlobUrl: false,
          originalWidth: data.original_width,
          originalHeight: data.original_height,
          outputWidth: data.output_width,
          outputHeight: data.output_height,
          originalBytes: data.original_bytes,
          outputBytes: data.output_bytes,
          format: data.format,
          qualityUsed: data.quality_used,
        });
      } else {
        setStatus("processing");
        setStatusMsg("Resizing and encoding image...");
        const out = await resizeImageClient({
          file: selectedFile,
          resizeMethod,
          width,
          height,
          percentage,
          preset,
          maintainAspectRatio: maintainAspect,
          targetSize,
          unit: sizeUnit,
          outputFormat,
          quality: effectiveQuality,
          compress,
        });
        const blobUrl = URL.createObjectURL(out.blob);
        const filename = `${getBaseName(selectedFile.name, "image")}_resized${out.extension}`;

        setResult({
          previewUrl: blobUrl,
          downloadUrl: blobUrl,
          filename,
          isBlobUrl: true,
          originalWidth: out.originalWidth,
          originalHeight: out.originalHeight,
          outputWidth: out.outputWidth,
          outputHeight: out.outputHeight,
          originalBytes: out.originalBytes,
          outputBytes: out.outputBytes,
          format: out.format,
          qualityUsed: out.qualityUsed,
        });
      }

      setStatus("completed");
      setStatusMsg("Image resized and ready to download.");
      toast.success("Image resized successfully!");
    } catch (error) {
      console.error(error);
      setStatus("failed");
      setStatusMsg(error.message || "Resize failed");
      toast.error(error.message || "Resize failed");
    }
  };

  const sizeDeltaPct = result
    ? Math.round(((result.outputBytes - result.originalBytes) / Math.max(1, result.originalBytes)) * 100)
    : 0;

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

        <h1 className="text-4xl font-bold text-center mb-3">Image Resizer</h1>
        <p className="text-center text-gray-400 mb-3">
          Resize, crop to social presets, convert format (JPG / PNG / WebP), and compress images.
        </p>
        <p className="text-center text-xs text-green-400 mb-10">
          {IS_AWS
            ? "Powered by AWS Lambda (Pillow Lanczos) + private S3 temporary storage."
            : "Processed privately in your browser using HTML5 Canvas."}
        </p>

        <div className="bg-white/5 border border-white/10 rounded-3xl p-6 md:p-8">
          {/* Upload */}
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
              <div className="text-center">
                <img
                  src={preview}
                  alt="preview"
                  className="max-h-72 rounded-2xl object-contain mx-auto"
                />
                <p className="text-sm text-gray-300 mt-3">
                  {selectedFile?.name}
                  {origDims ? ` • ${origDims.width}×${origDims.height} px` : ""} •{" "}
                  {formatBytes(selectedFile?.size)}
                </p>
              </div>
            ) : (
              <div className="text-center">
                <FaImage className="text-6xl mx-auto mb-4 text-purple-400" />
                <h2 className="text-2xl font-bold mb-2">Upload Image</h2>
                <p className="text-gray-400">JPG, JPEG, PNG, WebP (max 20 MB)</p>
              </div>
            )}
          </label>

          {/* Method Tabs */}
          <div className="mt-8">
            <h3 className="font-bold text-lg mb-4">Resize Mode</h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
              {[
                { id: "dimensions", label: "Custom Size" },
                { id: "percentage", label: "Percentage" },
                { id: "preset", label: "Social Presets" },
                { id: "size", label: "Target File Size" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setResizeMethod(tab.id)}
                  className={`py-3 px-4 rounded-xl text-sm font-semibold border transition ${
                    resizeMethod === tab.id
                      ? "bg-purple-600 border-purple-400 text-white"
                      : "bg-black/30 border-white/10 text-gray-300 hover:bg-white/10"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {resizeMethod === "dimensions" && (
              <div className="space-y-4">
                <div className="grid md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm text-gray-400 mb-1">Width (px)</label>
                    <input
                      type="number"
                      min="1"
                      max="16384"
                      value={width}
                      onChange={(e) => handleWidthChange(e.target.value)}
                      className="w-full bg-black/30 border border-white/10 p-3.5 rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-sm text-gray-400 mb-1">Height (px)</label>
                    <input
                      type="number"
                      min="1"
                      max="16384"
                      value={height}
                      onChange={(e) => handleHeightChange(e.target.value)}
                      className="w-full bg-black/30 border border-white/10 p-3.5 rounded-xl"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMaintainAspect((v) => !v)}
                  className="inline-flex items-center gap-2 text-sm text-purple-300 hover:text-purple-200"
                >
                  {maintainAspect ? <FaLock /> : <FaUnlock />}
                  Maintain aspect ratio: {maintainAspect ? "ON" : "OFF"}
                </button>
              </div>
            )}

            {resizeMethod === "percentage" && (
              <div>
                <label className="block text-sm text-gray-400 mb-2">
                  Scale: <strong>{percentage}%</strong>
                  {origDims
                    ? ` (${Math.max(1, Math.round((origDims.width * Number(percentage)) / 100))}×${Math.max(1, Math.round((origDims.height * Number(percentage)) / 100))} px)`
                    : ""}
                </label>
                <input
                  type="range"
                  min="10"
                  max="300"
                  step="5"
                  value={percentage}
                  onChange={(e) => setPercentage(e.target.value)}
                  className="w-full accent-purple-500"
                />
              </div>
            )}

            {resizeMethod === "preset" && (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {SOCIAL_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPreset(p.id)}
                    className={`p-3.5 rounded-xl border text-left transition ${
                      preset === p.id
                        ? "bg-purple-600/30 border-purple-400"
                        : "bg-black/30 border-white/10 hover:bg-white/5"
                    }`}
                  >
                    <p className="font-semibold text-sm">{p.label}</p>
                    <p className="text-xs text-gray-400">
                      {p.width} × {p.height} px
                    </p>
                  </button>
                ))}
              </div>
            )}

            {resizeMethod === "size" && (
              <div className="space-y-2">
                <div className="flex gap-4">
                  <input
                    type="number"
                    min="1"
                    step="any"
                    placeholder="Target Size"
                    value={targetSize}
                    onChange={(e) => setTargetSize(e.target.value)}
                    className="flex-1 bg-black/30 border border-white/10 p-3.5 rounded-xl"
                  />
                  <select
                    value={sizeUnit}
                    onChange={(e) => setSizeUnit(e.target.value)}
                    className="bg-black/30 border border-white/10 p-3.5 rounded-xl"
                  >
                    <option value="KB">KB</option>
                    <option value="MB">MB</option>
                  </select>
                </div>
                {outputFormat === "png" && (
                  <p className="text-xs text-yellow-300">
                    Note: PNG is lossless, so Target File Size mode automatically encodes output as JPEG to reach your target size.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Output Options */}
          <div className="grid md:grid-cols-3 gap-4 mt-8 pt-6 border-t border-white/10">
            <div>
              <label className="block text-sm text-gray-400 mb-2">Output Format</label>
              <select
                value={outputFormat}
                onChange={(e) => setOutputFormat(e.target.value)}
                className="w-full bg-black/30 border border-white/10 p-3.5 rounded-xl"
              >
                <option value="jpeg">JPG / JPEG</option>
                <option value="png">PNG</option>
                <option value="webp">WebP</option>
              </select>
            </div>

            <div>
              <label className="block text-sm text-gray-400 mb-2">
                Quality: <strong>{outputFormat === "png" ? "Lossless" : `${quality}%`}</strong>
              </label>
              <input
                type="range"
                min="10"
                max="100"
                disabled={outputFormat === "png"}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
                className="w-full accent-purple-500 mt-2 disabled:opacity-40"
              />
            </div>

            <div className="flex items-end">
              <label className="flex items-center gap-3 bg-black/30 border border-white/10 px-4 py-3.5 rounded-xl w-full cursor-pointer">
                <input
                  type="checkbox"
                  checked={compress}
                  onChange={(e) => setCompress(e.target.checked)}
                  className="w-4 h-4 accent-purple-500"
                />
                <span className="text-sm">Compress image (≤ 75%)</span>
              </label>
            </div>
          </div>

          <button
            onClick={handleResize}
            disabled={status === "uploading" || status === "processing" || !selectedFile}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg hover:opacity-90 transition flex items-center justify-center gap-3 disabled:opacity-50"
          >
            {status === "uploading" || status === "processing" ? (
              <>
                <ClipLoader color="#fff" size={22} />
                <span>{status === "uploading" ? "Uploading..." : "Processing..."}</span>
              </>
            ) : (
              "Resize Image"
            )}
          </button>

          <StatusSteps status={status} message={statusMsg} />

          {/* Before / After Comparison */}
          {result && (
            <div className="mt-8 pt-6 border-t border-white/10">
              <div className="grid md:grid-cols-2 gap-6">
                <div className="bg-black/30 border border-white/10 rounded-2xl p-4">
                  <h3 className="font-bold mb-2">Before</h3>
                  <img
                    src={preview}
                    alt="Original"
                    className="rounded-xl w-full max-h-72 object-contain bg-black/40"
                  />
                  <p className="text-xs text-gray-400 mt-3">
                    {result.originalWidth}×{result.originalHeight} px •{" "}
                    {formatBytes(result.originalBytes)}
                  </p>
                </div>

                <div className="bg-black/30 border border-purple-500/40 rounded-2xl p-4">
                  <h3 className="font-bold mb-2">
                    After ({result.format.toUpperCase()})
                  </h3>
                  <img
                    src={result.previewUrl}
                    alt="Resized"
                    className="rounded-xl w-full max-h-72 object-contain bg-black/40"
                  />
                  <p className="text-xs text-gray-300 mt-3">
                    {result.outputWidth}×{result.outputHeight} px •{" "}
                    {formatBytes(result.outputBytes)}{" "}
                    <span className={sizeDeltaPct <= 0 ? "text-green-400" : "text-yellow-300"}>
                      ({sizeDeltaPct > 0 ? `+${sizeDeltaPct}%` : `${sizeDeltaPct}%`})
                    </span>
                    {result.qualityUsed ? ` • Q${result.qualityUsed}` : ""}
                  </p>
                </div>
              </div>

              <a
                href={result.downloadUrl}
                download={result.filename}
                className="w-full mt-6 bg-green-600 hover:bg-green-700 py-4 rounded-2xl font-bold text-lg transition flex items-center justify-center gap-3"
              >
                <FaDownload />
                Download Resized Image
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
