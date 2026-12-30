import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  FaArrowLeft,
  FaExclamationTriangle,
  FaImage,
} from "react-icons/fa";
import { FaWandMagicSparkles } from "react-icons/fa6";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import {
  MAX_IMAGE_SIZE,
  getBaseName,
  getExtension,
  upscaleImageStandardClient,
} from "../utils/fileProcessors";

const ALLOWED_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export default function PhotoEnhancer() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [processedImage, setProcessedImage] = useState(null);
  const [outputDims, setOutputDims] = useState(null);
  const [loading, setLoading] = useState(false);
  const [upscaleFactor, setUpscaleFactor] = useState("2");

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  useEffect(() => {
    return () => {
      if (processedImage) URL.revokeObjectURL(processedImage);
    };
  }, [processedImage]);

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
    if (processedImage) URL.revokeObjectURL(processedImage);

    setSelectedFile(file);
    setPreview(URL.createObjectURL(file));
    setProcessedImage(null);
    setOutputDims(null);
  };

  const handleUpscale = async () => {
    if (!selectedFile) {
      toast.error("Please select an image");
      return;
    }

    try {
      setLoading(true);
      const result = await upscaleImageStandardClient(
        selectedFile,
        Number(upscaleFactor)
      );

      if (processedImage) URL.revokeObjectURL(processedImage);
      const imageUrl = URL.createObjectURL(result.blob);
      setProcessedImage(imageUrl);
      setOutputDims({ width: result.width, height: result.height });

      toast.success(
        `Standard non-AI upscale complete (${result.width}×${result.height})`
      );
    } catch (error) {
      console.error(error);
      toast.error(error.message || "Upscale failed");
    } finally {
      setLoading(false);
    }
  };

  const handleDownload = () => {
    if (!processedImage) return;

    const originalName = getBaseName(selectedFile?.name, "image");
    const a = document.createElement("a");
    a.href = processedImage;
    a.download = `${originalName}_upscaled_${upscaleFactor}x.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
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

        <h1 className="text-4xl font-bold text-center mb-4">
          AI Photo Enhancer
        </h1>

        <p className="text-center text-gray-400 mb-6">
          Status: Partially Working on Cloudflare Free Plan (Standard Non-AI Upscale Only)
        </p>

        <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-2xl p-5 mb-8 flex items-start gap-4">
          <FaExclamationTriangle className="text-yellow-400 text-2xl shrink-0 mt-1" />
          <div className="text-sm text-yellow-100 space-y-1">
            <p className="font-bold text-base text-yellow-300">
              Real-ESRGAN &amp; GFPGAN Are Not Supported on Cloudflare Free Plan
            </p>
            <p>
              Neural super-resolution and face restoration require PyTorch/GPU
              resources unavailable on Workers Free (10 ms CPU limit, 128 MB
              RAM, and no free Workers AI upscaling model). The original Python{" "}
              <code>photo_enhancer.py</code> was also a Pillow LANCZOS
              placeholder rather than Real-ESRGAN/GFPGAN.
            </p>
            <p className="text-yellow-200/90">
              Below you can still run <strong>standard non-AI 2x/4x upscaling</strong>{" "}
              in your browser (not neural enhancement).
            </p>
          </div>
        </div>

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
                alt="Preview"
                className="max-h-80 rounded-2xl object-contain"
              />
            ) : (
              <div className="text-center">
                <FaImage className="text-6xl mx-auto mb-4 text-purple-400" />
                <h2 className="text-2xl font-bold mb-2">Upload Photo</h2>
                <p className="text-gray-400">
                  JPG, PNG, WEBP Supported (max 20 MB)
                </p>
              </div>
            )}
          </label>

          <div className="grid md:grid-cols-2 gap-6 mt-8">
            <div className="bg-white/5 p-5 rounded-2xl border border-white/10">
              <h3 className="font-bold text-lg mb-4">Upscale Settings</h3>

              <label className="flex items-center justify-between mb-5 opacity-60 cursor-not-allowed">
                <span>Face Restoration (GFPGAN — Unavailable on Free Plan)</span>
                <input
                  type="checkbox"
                  checked={false}
                  disabled
                  className="w-5 h-5"
                />
              </label>

              <div>
                <label className="block mb-3">
                  Standard Upscale Factor (Non-AI)
                </label>

                <select
                  value={upscaleFactor}
                  onChange={(e) => setUpscaleFactor(e.target.value)}
                  className="w-full bg-black/30 border border-white/10 rounded-xl p-3"
                >
                  <option value="2">2x Upscale (Canvas Interpolation)</option>
                  <option value="4">4x Upscale (Canvas Interpolation)</option>
                </select>
              </div>
            </div>

            <div className="bg-gradient-to-r from-purple-600/20 to-pink-600/20 p-5 rounded-2xl border border-white/10">
              <div className="flex items-center gap-3 mb-3">
                <FaWandMagicSparkles />
                <h3 className="font-bold text-lg">Free Plan Feature Status</h3>
              </div>

              <ul className="space-y-2 text-gray-300 text-sm">
                <li className="text-green-400">
                  ✓ Standard 2x / 4x Browser Upscaling (Non-AI PNG output)
                </li>
                <li className="text-red-400">
                  ✗ Real-ESRGAN AI Upscaling (Blocked on Free Plan)
                </li>
                <li className="text-red-400">
                  ✗ GFPGAN Face Restoration (Blocked on Free Plan)
                </li>
                <li className="text-red-400">
                  ✗ Neural Denoising / Detail Recovery (Blocked on Free Plan)
                </li>
              </ul>
            </div>
          </div>

          <button
            onClick={handleUpscale}
            disabled={loading}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg hover:opacity-90 transition flex items-center justify-center disabled:opacity-50"
          >
            {loading ? (
              <ClipLoader color="#ffffff" size={24} />
            ) : (
              "Upscale Image (Standard Non-AI)"
            )}
          </button>

          {processedImage && (
            <>
              <div className="grid md:grid-cols-2 gap-6 mt-8">
                <div>
                  <h3 className="font-bold text-lg mb-3">Original Photo</h3>
                  <img
                    src={preview}
                    alt="Original"
                    className="rounded-2xl border border-white/10"
                  />
                </div>

                <div>
                  <h3 className="font-bold text-lg mb-3">
                    Upscaled Photo (Non-AI
                    {outputDims ? ` • ${outputDims.width}×${outputDims.height}` : ""})
                  </h3>
                  <img
                    src={processedImage}
                    alt="Upscaled"
                    className="rounded-2xl border border-purple-500"
                  />
                </div>
              </div>

              <button
                onClick={handleDownload}
                className="w-full mt-6 bg-green-600 hover:bg-green-700 py-4 rounded-2xl font-bold text-lg transition"
              >
                Download Upscaled PNG
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
