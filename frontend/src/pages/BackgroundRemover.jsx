import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowLeft, FaExclamationTriangle, FaImage } from "react-icons/fa";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import { apiFetch, parseApiError } from "../utils/apiClient";
import { MAX_IMAGE_SIZE, getExtension } from "../utils/fileProcessors";

const ALLOWED_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export default function BackgroundRemover() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [serverMessage, setServerMessage] = useState(null);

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
    setServerMessage(null);
  };

  const handleRemoveBg = async () => {
    if (!selectedFile) {
      toast.error("Please select an image");
      return;
    }

    try {
      setLoading(true);
      setServerMessage(null);

      const formData = new FormData();
      formData.append("file", selectedFile);

      const response = await apiFetch("/remove-background", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        const message = await parseApiError(
          response,
          "Background removal is not supported on Cloudflare Free Plan."
        );
        setServerMessage(message);
        throw new Error(message);
      }

      toast.success("Background removed successfully");
    } catch (error) {
      console.error(error);
      toast.error(error.message || "Background removal failed");
    } finally {
      setLoading(false);
    }
  };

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

        <h1 className="text-4xl font-bold text-center mb-4">
          Background Remover
        </h1>

        <p className="text-center text-gray-400 mb-6">
          AI background removal using rembg / ONNX Runtime.
        </p>

        <div className="bg-red-500/10 border border-red-500/30 rounded-2xl p-5 mb-8 flex items-start gap-4">
          <FaExclamationTriangle className="text-red-400 text-2xl shrink-0 mt-1" />
          <div className="text-sm text-red-100 space-y-1">
            <p className="font-bold text-base text-red-300">
              Not Supported on Cloudflare Free Plan
            </p>
            <p>
              The original backend relies on <code>rembg</code>,{" "}
              <code>onnxruntime</code>, and the ~176 MB <code>u2net.onnx</code>{" "}
              model. Cloudflare Workers Free enforces a 10 ms CPU limit, 128 MB
              RAM, and 64 MiB bundle size, and Cloudflare&apos;s free Workers AI
              catalog does not include a background-removal model.
            </p>
            <p className="text-red-200/80">
              We do not fake results. Upload validation and the honest{" "}
              <code>/api/remove-background</code> endpoint remain active.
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
                alt="preview"
                className="max-h-80 rounded-2xl object-contain"
              />
            ) : (
              <div className="text-center">
                <FaImage className="text-6xl mx-auto mb-4 text-purple-400" />
                <h2 className="text-2xl font-bold mb-2">Upload Image</h2>
                <p className="text-gray-400">
                  JPG, PNG, WEBP Supported (max 20 MB)
                </p>
              </div>
            )}
          </label>

          <button
            onClick={handleRemoveBg}
            disabled={loading}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg hover:opacity-90 transition flex items-center justify-center disabled:opacity-50"
          >
            {loading ? (
              <ClipLoader color="#fff" size={24} />
            ) : (
              "Check Free Plan API Status"
            )}
          </button>

          {serverMessage && (
            <div className="mt-6 bg-black/40 border border-red-500/30 rounded-2xl p-4 text-sm text-red-200">
              {serverMessage}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
