import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowLeft, FaDownload, FaExchangeAlt } from "react-icons/fa";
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

export default function ImageConverter() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [outputFormat, setOutputFormat] = useState("webp");
  const [quality, setQuality] = useState(92);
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

  const handleConvert = async () => {
    if (!selectedFile) return toast.error("Please select an image");
    try {
      setResult(null);
      if (IS_AWS) {
        setStatus("uploading");
        setStatusMsg("Uploading image to private S3...");
        const key = await uploadFileToS3(selectedFile, "image");
        setStatus("processing");
        setStatusMsg(`Converting to ${outputFormat.toUpperCase()} on AWS Lambda...`);
        const data = await apiJson("/images/convert", {
          key,
          filename: selectedFile.name,
          output_format: outputFormat,
          quality: Number(quality),
        });
        setResult({
          url: data.download_url,
          filename: data.filename,
          isBlobUrl: false,
          outBytes: data.output_bytes,
          format: data.format,
        });
      } else {
        setStatus("processing");
        setStatusMsg(`Converting to ${outputFormat.toUpperCase()} in browser...`);
        const out = await resizeImageClient({
          file: selectedFile,
          resizeMethod: "percentage",
          percentage: 100,
          outputFormat,
          quality: Number(quality),
        });
        setResult({
          url: URL.createObjectURL(out.blob),
          filename: `${getBaseName(selectedFile.name, "image")}_converted${out.extension}`,
          isBlobUrl: true,
          outBytes: out.outputBytes,
          format: out.format,
        });
      }
      setStatus("completed");
      setStatusMsg("Format conversion complete.");
      toast.success("Image converted!");
    } catch (err) {
      setStatus("failed");
      setStatusMsg(err.message || "Conversion failed");
      toast.error(err.message || "Conversion failed");
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-black via-gray-900 to-purple-950 text-white px-4 py-12">
      <div className="max-w-4xl mx-auto">
        <Link to="/" className="inline-flex items-center gap-2 text-gray-400 hover:text-white mb-6">
          <FaArrowLeft /> Back to Tools
        </Link>
        <h1 className="text-4xl font-bold text-center mb-3">Image Converter</h1>
        <p className="text-center text-gray-400 mb-10">
          Convert seamlessly between JPG, PNG, and WebP formats.
        </p>

        <div className="bg-white/5 border border-white/10 rounded-3xl p-6 md:p-8">
          <label htmlFor="convUpload" className="border-2 border-dashed border-white/20 rounded-3xl p-10 flex flex-col items-center justify-center cursor-pointer hover:bg-white/5">
            <input id="convUpload" type="file" accept=".jpg,.jpeg,.png,.webp" className="hidden" onChange={handleFileChange} />
            {preview ? (
              <div className="text-center">
                <img src={preview} alt="preview" className="max-h-72 rounded-2xl mx-auto object-contain" />
                <p className="text-sm text-gray-300 mt-3">{selectedFile?.name} • {formatBytes(selectedFile?.size)}</p>
              </div>
            ) : (
              <div className="text-center">
                <FaExchangeAlt className="text-5xl mx-auto mb-3 text-purple-400" />
                <h2 className="text-xl font-bold">Upload Image to Convert</h2>
                <p className="text-sm text-gray-400 mt-1">JPG, PNG, WebP (max 20 MB)</p>
              </div>
            )}
          </label>

          <div className="grid sm:grid-cols-2 gap-4 mt-8">
            <div>
              <label className="block text-sm text-gray-400 mb-2">Target Format</label>
              <select value={outputFormat} onChange={(e) => setOutputFormat(e.target.value)} className="w-full bg-black/30 border border-white/10 p-3.5 rounded-xl">
                <option value="png">PNG (Lossless + Alpha)</option>
                <option value="webp">WebP (Small + Alpha)</option>
                <option value="jpeg">JPG / JPEG</option>
              </select>
            </div>
            <div>
              <label className="block text-sm text-gray-400 mb-2">Quality: {outputFormat === "png" ? "Lossless" : `${quality}%`}</label>
              <input type="range" min="10" max="100" disabled={outputFormat === "png"} value={quality} onChange={(e) => setQuality(Number(e.target.value))} className="w-full accent-purple-500 mt-3 disabled:opacity-40" />
            </div>
          </div>

          <button onClick={handleConvert} disabled={status === "uploading" || status === "processing" || !selectedFile} className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3 disabled:opacity-50">
            {status === "uploading" || status === "processing" ? <ClipLoader color="#fff" size={22} /> : `Convert to ${outputFormat.toUpperCase()}`}
          </button>

          <StatusSteps status={status} message={statusMsg} />

          {result && (
            <a href={result.url} download={result.filename} className="w-full mt-6 bg-green-600 hover:bg-green-700 py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3">
              <FaDownload /> Download {result.format.toUpperCase()} ({formatBytes(result.outBytes)})
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
