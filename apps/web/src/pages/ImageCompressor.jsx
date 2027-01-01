import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowLeft, FaCompressArrowsAlt, FaDownload } from "react-icons/fa";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import StatusSteps from "../components/StatusSteps";
import { IS_AWS } from "../config";
import { apiJson, uploadFileToS3 } from "../utils/apiClient";
import {
  MAX_IMAGE_SIZE,
  formatBytes,
  getBaseName,
  getExtension,
  resizeImageClient,
} from "../utils/fileProcessors";

const ALLOWED_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export default function ImageCompressor() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [outputFormat, setOutputFormat] = useState("jpeg");
  const [quality, setQuality] = useState(70);
  const [targetSize, setTargetSize] = useState("");
  const [unit, setUnit] = useState("KB");
  const [status, setStatus] = useState("idle");
  const [statusMsg, setStatusMsg] = useState("");
  const [result, setResult] = useState(null);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  useEffect(() => () => { if (result?.isBlobUrl && result.url) URL.revokeObjectURL(result.url); }, [result]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!ALLOWED_EXTS.includes(getExtension(file.name))) {
      toast.error("Only JPG, PNG and WebP files are supported");
      return;
    }
    if (file.size > MAX_IMAGE_SIZE) {
      toast.error("Maximum file size is 20MB");
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setSelectedFile(file);
    setPreview(URL.createObjectURL(file));
    setResult(null);
    setStatus("idle");
  };

  const handleCompress = async () => {
    if (!selectedFile) return toast.error("Please select an image");
    try {
      setResult(null);
      if (IS_AWS) {
        setStatus("uploading");
        setStatusMsg("Uploading image to private S3...");
        const key = await uploadFileToS3(selectedFile, "image");
        setStatus("processing");
        setStatusMsg("Compressing image on AWS Lambda...");
        const data = await apiJson("/images/compress", {
          key,
          filename: selectedFile.name,
          output_format: outputFormat,
          quality: Number(quality),
          target_size: targetSize ? Number(targetSize) : null,
          unit,
        });
        setResult({
          url: data.download_url,
          filename: data.filename,
          isBlobUrl: false,
          origBytes: data.original_bytes,
          outBytes: data.output_bytes,
          format: data.format,
          qualityUsed: data.quality_used,
        });
      } else {
        setStatus("processing");
        setStatusMsg("Compressing image in browser...");
        const out = await resizeImageClient({
          file: selectedFile,
          resizeMethod: targetSize ? "size" : "percentage",
          percentage: 100,
          targetSize: targetSize || undefined,
          unit,
          outputFormat: outputFormat === "png" ? "webp" : outputFormat,
          quality: Number(quality),
          compress: true,
        });
        setResult({
          url: URL.createObjectURL(out.blob),
          filename: `${getBaseName(selectedFile.name, "image")}_compressed${out.extension}`,
          isBlobUrl: true,
          origBytes: out.originalBytes,
          outBytes: out.outputBytes,
          format: out.format,
          qualityUsed: out.qualityUsed,
        });
      }
      setStatus("completed");
      setStatusMsg("Compression complete.");
      toast.success("Image compressed!");
    } catch (err) {
      setStatus("failed");
      setStatusMsg(err.message || "Compression failed");
      toast.error(err.message || "Compression failed");
    }
  };

  const savedPct = result
    ? Math.round(((result.origBytes - result.outBytes) / Math.max(1, result.origBytes)) * 100)
    : 0;

  return (
    <div className="min-h-screen bg-gradient-to-br from-black via-gray-900 to-purple-950 text-white px-4 py-12">
      <div className="max-w-4xl mx-auto">
        <Link to="/" className="inline-flex items-center gap-2 text-gray-400 hover:text-white mb-6">
          <FaArrowLeft /> Back to Tools
        </Link>
        <h1 className="text-4xl font-bold text-center mb-3">Image Compressor</h1>
        <p className="text-center text-gray-400 mb-10">
          Reduce JPG and WebP file sizes by quality slider or target KB/MB.
        </p>

        <div className="bg-white/5 border border-white/10 rounded-3xl p-6 md:p-8">
          <label htmlFor="compUpload" className="border-2 border-dashed border-white/20 rounded-3xl p-10 flex flex-col items-center justify-center cursor-pointer hover:bg-white/5">
            <input id="compUpload" type="file" accept=".jpg,.jpeg,.png,.webp" className="hidden" onChange={handleFileChange} />
            {preview ? (
              <div className="text-center">
                <img src={preview} alt="preview" className="max-h-72 rounded-2xl mx-auto object-contain" />
                <p className="text-sm text-gray-300 mt-3">{selectedFile?.name} • {formatBytes(selectedFile?.size)}</p>
              </div>
            ) : (
              <div className="text-center">
                <FaCompressArrowsAlt className="text-5xl mx-auto mb-3 text-purple-400" />
                <h2 className="text-xl font-bold">Upload Image to Compress</h2>
                <p className="text-sm text-gray-400 mt-1">JPG, PNG, WebP (max 20 MB)</p>
              </div>
            )}
          </label>

          <div className="grid md:grid-cols-3 gap-4 mt-8">
            <div>
              <label className="block text-sm text-gray-400 mb-2">Format</label>
              <select value={outputFormat} onChange={(e) => setOutputFormat(e.target.value)} className="w-full bg-black/30 border border-white/10 p-3.5 rounded-xl">
                <option value="jpeg">JPEG</option>
                <option value="webp">WebP</option>
              </select>
            </div>
            <div>
              <label className="block text-sm text-gray-400 mb-2">Quality: {quality}%</label>
              <input type="range" min="10" max="95" value={quality} onChange={(e) => setQuality(Number(e.target.value))} className="w-full accent-purple-500 mt-3" />
            </div>
            <div>
              <label className="block text-sm text-gray-400 mb-2">Optional Target Size</label>
              <div className="flex gap-2">
                <input type="number" min="1" placeholder="e.g. 150" value={targetSize} onChange={(e) => setTargetSize(e.target.value)} className="w-full bg-black/30 border border-white/10 p-3 rounded-xl" />
                <select value={unit} onChange={(e) => setUnit(e.target.value)} className="bg-black/30 border border-white/10 p-3 rounded-xl">
                  <option value="KB">KB</option>
                  <option value="MB">MB</option>
                </select>
              </div>
            </div>
          </div>

          <button onClick={handleCompress} disabled={status === "uploading" || status === "processing" || !selectedFile} className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3 disabled:opacity-50">
            {status === "uploading" || status === "processing" ? <ClipLoader color="#fff" size={22} /> : "Compress Image"}
          </button>

          <StatusSteps status={status} message={statusMsg} />

          {result && (
            <div className="mt-6 text-center space-y-4">
              <p className="text-sm text-gray-300">
                {formatBytes(result.origBytes)} → <strong className="text-green-400">{formatBytes(result.outBytes)}</strong> ({savedPct >= 0 ? `${savedPct}% smaller` : `${Math.abs(savedPct)}% larger`}) • {result.format.toUpperCase()}
              </p>
              <a href={result.url} download={result.filename} className="w-full bg-green-600 hover:bg-green-700 py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3">
                <FaDownload /> Download Compressed Image
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
