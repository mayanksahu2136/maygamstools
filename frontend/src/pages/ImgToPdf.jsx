import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowLeft, FaFilePdf } from "react-icons/fa";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import { apiFetch, parseApiError } from "../utils/apiClient";
import {
  MAX_EDGE_JPG_PDF_TOTAL,
  MAX_IMAGE_SIZE,
  MAX_IMG_TO_PDF_FILES,
  convertImagesToPdf,
  getBaseName,
  getExtension,
} from "../utils/fileProcessors";

const ALLOWED_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export default function ImgToPdf() {
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [previews, setPreviews] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    return () => {
      previews.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [previews]);

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    if (files.length > MAX_IMG_TO_PDF_FILES) {
      toast.error(`Maximum ${MAX_IMG_TO_PDF_FILES} images allowed`);
      e.target.value = "";
      return;
    }

    for (const file of files) {
      if (!ALLOWED_EXTS.includes(getExtension(file.name))) {
        toast.error(`Unsupported file type: ${file.name}`);
        e.target.value = "";
        return;
      }
      if (file.size > MAX_IMAGE_SIZE) {
        toast.error(`${file.name} exceeds 20MB limit`);
        e.target.value = "";
        return;
      }
    }

    setPreviews((prev) => {
      prev.forEach((url) => URL.revokeObjectURL(url));
      return files.map((file) => URL.createObjectURL(file));
    });
    setSelectedFiles(files);
  };

  const handleConvert = async () => {
    if (!selectedFiles.length) {
      toast.error("Please select images");
      return;
    }

    try {
      setLoading(true);

      const allJpeg = selectedFiles.every((f) => {
        const ext = getExtension(f.name);
        return ext === ".jpg" || ext === ".jpeg";
      });
      const totalBytes = selectedFiles.reduce((sum, f) => sum + f.size, 0);

      let blob;
      if (allJpeg && totalBytes <= MAX_EDGE_JPG_PDF_TOTAL) {
        // Use the same-origin Cloudflare Worker API for direct JPEG -> PDF embedding
        const formData = new FormData();
        for (const file of selectedFiles) {
          formData.append("files", file);
        }

        const response = await apiFetch("/img-to-pdf", {
          method: "POST",
          body: formData,
        });

        if (!response.ok) {
          const message = await parseApiError(response, "Conversion failed");
          throw new Error(message);
        }
        blob = await response.blob();
      } else {
        // Handle PNG/WEBP or very large batches in-browser with pdf-lib
        blob = await convertImagesToPdf(selectedFiles);
      }

      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const originalName = getBaseName(selectedFiles[0].name, "images");
      a.download = `${originalName}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);

      toast.success("PDF downloaded");
    } catch (error) {
      console.error(error);
      toast.error(error.message || "Conversion failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-black via-gray-900 to-purple-950 text-white px-4 py-12">
      <div className="max-w-3xl mx-auto">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-gray-400 hover:text-white mb-6 transition"
        >
          <FaArrowLeft />
          Back to Tools
        </Link>

        <h1 className="text-4xl font-bold text-center mb-4">
          Image to PDF Converter
        </h1>

        <p className="text-center text-gray-400 mb-3">
          Convert JPG, PNG and WEBP images into multi-page PDF files instantly.
        </p>

        <p className="text-center text-xs text-green-400 mb-10">
          JPEGs convert via the Cloudflare Worker API (/api/img-to-pdf); PNG/WEBP and large batches convert in your browser via pdf-lib.
        </p>

        <div className="bg-white/5 border border-white/10 rounded-3xl p-8">
          <label
            htmlFor="imageUpload"
            className="border-2 border-dashed border-white/20 rounded-3xl p-10 flex flex-col items-center justify-center cursor-pointer hover:bg-white/5 transition"
          >
            <input
              type="file"
              multiple
              id="imageUpload"
              className="hidden"
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
              onChange={handleFileChange}
            />

            {selectedFiles.length > 0 ? (
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mb-2 w-full">
                {previews.map((preview, index) => (
                  <img
                    key={index}
                    src={preview}
                    alt={`Preview ${index + 1}`}
                    className="w-full h-32 object-cover rounded-xl"
                  />
                ))}
              </div>
            ) : (
              <div className="text-center">
                <FaFilePdf className="text-6xl mx-auto mb-4 text-red-400" />
                <h2 className="text-2xl font-bold mb-2">Upload Images</h2>
                <p className="text-gray-400">
                  Select up to 50 JPG, PNG, or WEBP images (max 20 MB each)
                </p>
              </div>
            )}
          </label>

          <button
            onClick={handleConvert}
            disabled={loading}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg flex items-center justify-center disabled:opacity-50"
          >
            {loading ? <ClipLoader color="#fff" size={24} /> : "Convert to PDF"}
          </button>
        </div>
      </div>
    </div>
  );
}
