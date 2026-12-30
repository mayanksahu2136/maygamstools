import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowLeft, FaImage } from "react-icons/fa";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import {
  MAX_IMAGE_SIZE,
  getBaseName,
  getExtension,
  resizeImageClient,
} from "../utils/fileProcessors";

const ALLOWED_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export default function ImageResizer() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [resizeMethod, setResizeMethod] = useState("dimensions");
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState("");
  const [targetSize, setTargetSize] = useState("");
  const [sizeUnit, setSizeUnit] = useState("KB");
  const [loading, setLoading] = useState(false);
  const [lastInfo, setLastInfo] = useState(null);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_EXTS.includes(getExtension(file.name))) {
      toast.error("Only JPG, PNG and WEBP files are supported");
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
    setLastInfo(null);
  };

  const handleResize = async () => {
    if (!selectedFile) {
      toast.error("Please select an image");
      return;
    }

    try {
      setLoading(true);
      const result = await resizeImageClient({
        file: selectedFile,
        resizeMethod,
        width,
        height,
        targetSize,
        unit: sizeUnit,
      });

      const url = window.URL.createObjectURL(result.blob);
      const a = document.createElement("a");
      a.href = url;
      const name = getBaseName(selectedFile.name, "image");
      a.download = `${name}_resized.jpg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);

      setLastInfo(result);
      toast.success(
        `Image resized (${result.width}×${result.height}, ${(result.sizeBytes / 1024).toFixed(1)} KB)`
      );
    } catch (error) {
      console.error(error);
      toast.error(error.message || "Resize failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-black via-gray-900 to-purple-950 text-white px-4 py-12">
      <div className="max-w-4xl mx-auto">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-gray-400 hover:text-white mb-6 transition"
        >
          <FaArrowLeft />
          Back to Tools
        </Link>

        <h1 className="text-4xl font-bold text-center mb-4">Image Resizer</h1>

        <p className="text-center text-gray-400 mb-3">
          Resize images by dimensions or target JPEG file size.
        </p>

        <p className="text-center text-xs text-green-400 mb-10">
          Processed privately in your browser using HTML5 Canvas (Cloudflare Free Plan compatible).
        </p>

        <div className="bg-white/5 border border-white/10 rounded-3xl p-8">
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
                className="max-h-72 rounded-2xl object-contain"
              />
            ) : (
              <div className="text-center">
                <FaImage className="text-6xl mx-auto mb-4 text-purple-400" />
                <h2 className="text-2xl font-bold mb-2">Upload Image</h2>
                <p className="text-gray-400">
                  JPG, PNG, WEBP supported (max 20 MB)
                </p>
              </div>
            )}
          </label>

          <div className="mt-8">
            <h3 className="font-bold text-xl mb-4">Resize Method</h3>

            <div className="flex gap-8 mb-6">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  value="dimensions"
                  checked={resizeMethod === "dimensions"}
                  onChange={(e) => setResizeMethod(e.target.value)}
                />
                Width &amp; Height
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  value="size"
                  checked={resizeMethod === "size"}
                  onChange={(e) => setResizeMethod(e.target.value)}
                />
                File Size
              </label>
            </div>

            {resizeMethod === "dimensions" ? (
              <div className="grid md:grid-cols-2 gap-4">
                <input
                  type="number"
                  min="1"
                  max="16384"
                  placeholder="Width (px)"
                  value={width}
                  onChange={(e) => setWidth(e.target.value)}
                  className="bg-black/20 border border-white/10 p-4 rounded-xl"
                />

                <input
                  type="number"
                  min="1"
                  max="16384"
                  placeholder="Height (px)"
                  value={height}
                  onChange={(e) => setHeight(e.target.value)}
                  className="bg-black/20 border border-white/10 p-4 rounded-xl"
                />
              </div>
            ) : (
              <div className="flex gap-4">
                <input
                  type="number"
                  min="1"
                  step="any"
                  placeholder="Target Size"
                  value={targetSize}
                  onChange={(e) => setTargetSize(e.target.value)}
                  className="flex-1 bg-black/20 border border-white/10 p-4 rounded-xl"
                />

                <select
                  value={sizeUnit}
                  onChange={(e) => setSizeUnit(e.target.value)}
                  className="bg-black/20 border border-white/10 p-4 rounded-xl"
                >
                  <option value="KB">KB</option>
                  <option value="MB">MB</option>
                </select>
              </div>
            )}
          </div>

          <button
            onClick={handleResize}
            disabled={loading}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg hover:opacity-90 transition flex items-center justify-center disabled:opacity-50"
          >
            {loading ? <ClipLoader color="#fff" size={24} /> : "Resize Image"}
          </button>

          {lastInfo && (
            <p className="text-center text-sm text-gray-300 mt-4">
              Last output: {lastInfo.width}×{lastInfo.height} px •{" "}
              {(lastInfo.sizeBytes / 1024).toFixed(1)} KB • JPEG quality{" "}
              {lastInfo.qualityUsed}%
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
