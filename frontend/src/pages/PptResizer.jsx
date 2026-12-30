import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  FaArrowLeft,
  FaCheckCircle,
  FaDownload,
  FaFilePowerpoint,
  FaMagic,
  FaUpload,
} from "react-icons/fa";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import { apiFetch, parseApiError } from "../utils/apiClient";
import {
  MAX_PPTX_EDGE_SIZE,
  MAX_PPTX_SIZE,
  getBaseName,
  getExtension,
  resizePptxClient,
} from "../utils/fileProcessors";

export default function PptResizer() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState(null);
  const [resizeMode, setResizeMode] = useState("16:9");
  const [customWidth, setCustomWidth] = useState("13.333");
  const [customHeight, setCustomHeight] = useState("7.5");

  useEffect(() => {
    return () => {
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    };
  }, [downloadUrl]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (getExtension(file.name) !== ".pptx") {
      toast.error("Please upload a .pptx PowerPoint file");
      e.target.value = "";
      return;
    }

    if (file.size > MAX_PPTX_SIZE) {
      toast.error("Maximum file size is 95 MB");
      e.target.value = "";
      return;
    }

    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    setSelectedFile(file);
    setDownloadUrl(null);
    toast.success("PowerPoint selected");
  };

  const getDimensions = () => {
    switch (resizeMode) {
      case "16:9":
        return { width: "13.333", height: "7.5" };
      case "4:3":
        return { width: "10", height: "7.5" };
      case "A4-landscape":
        return { width: "11.693", height: "8.268" };
      case "A4-portrait":
        return { width: "8.268", height: "11.693" };
      case "custom":
        return { width: customWidth, height: customHeight };
      default:
        return { width: "13.333", height: "7.5" };
    }
  };

  const handleResize = async () => {
    if (!selectedFile) {
      toast.error("Please select a PowerPoint file");
      return;
    }

    const dimensions = getDimensions();
    const widthNum = Number(dimensions.width);
    const heightNum = Number(dimensions.height);

    if (!Number.isFinite(widthNum) || !Number.isFinite(heightNum) || widthNum <= 0 || heightNum <= 0) {
      toast.error("Please enter valid custom dimensions");
      return;
    }

    if (widthNum > 56 || heightNum > 56) {
      toast.error("Maximum dimension is 56 inches");
      return;
    }

    try {
      setLoading(true);
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      setDownloadUrl(null);

      let blob;
      if (selectedFile.size <= MAX_PPTX_EDGE_SIZE) {
        // Use the same-origin Cloudflare Worker surgical XML patcher for files <= 10 MB
        const formData = new FormData();
        formData.append("file", selectedFile);
        formData.append("width", dimensions.width);
        formData.append("height", dimensions.height);

        const response = await apiFetch("/ppt-resizer", {
          method: "POST",
          body: formData,
        });

        if (!response.ok) {
          const message = await parseApiError(response, "PowerPoint resizing failed");
          throw new Error(message);
        }
        blob = await response.blob();
      } else {
        // Process larger decks (10–95 MB) directly in the browser via JSZip
        blob = await resizePptxClient(selectedFile, widthNum, heightNum);
      }

      setDownloadUrl(URL.createObjectURL(blob));
      toast.success("PowerPoint resized successfully!");
    } catch (error) {
      console.error("PPT resize error:", error);
      toast.error(error.message || "PowerPoint resizing failed");
    } finally {
      setLoading(false);
    }
  };

  const handleDownload = () => {
    if (!downloadUrl || !selectedFile) return;

    const originalName = getBaseName(selectedFile.name, "presentation");
    const a = document.createElement("a");
    a.href = downloadUrl;
    a.download = `${originalName}_resized.pptx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const removeFile = () => {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    setSelectedFile(null);
    setDownloadUrl(null);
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

        {/* Header */}
        <div className="text-center mb-10">
          <div className="flex justify-center mb-5">
            <div className="bg-orange-500/10 border border-orange-500/20 p-5 rounded-3xl">
              <FaFilePowerpoint className="text-5xl text-orange-400" />
            </div>
          </div>

          <h1 className="text-4xl md:text-5xl font-bold mb-4">PPT Resizer</h1>

          <p className="text-gray-400 max-w-2xl mx-auto">
            Resize PowerPoint slide dimensions (<code>p:sldSz</code>) to
            widescreen, standard, A4, or custom sizes while preserving all
            slides, media, and themes.
          </p>

          <p className="text-xs text-green-400 mt-3">
            Files up to 10 MB resize via Cloudflare Worker API (/api/ppt-resizer); files 10–95 MB resize in your browser via JSZip.
          </p>
        </div>

        {/* Main Card */}
        <div className="bg-white/5 border border-white/10 rounded-3xl p-6 md:p-8">
          <label
            htmlFor="pptUpload"
            className="border-2 border-dashed border-white/20 rounded-3xl p-10 md:p-14 flex flex-col items-center justify-center cursor-pointer hover:bg-white/5 hover:border-purple-400/50 transition"
          >
            <input
              id="pptUpload"
              type="file"
              accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
              className="hidden"
              onChange={handleFileChange}
            />

            {!selectedFile ? (
              <>
                <FaUpload className="text-5xl text-purple-400 mb-5" />
                <h2 className="text-2xl font-bold mb-2">Upload PowerPoint</h2>
                <p className="text-gray-400 text-center">
                  Click to select a .pptx file
                </p>
                <p className="text-sm text-gray-500 mt-2">
                  Maximum file size: 95 MB
                </p>
              </>
            ) : (
              <div className="text-center">
                <FaFilePowerpoint className="text-6xl text-orange-400 mx-auto mb-5" />
                <h2 className="text-xl font-bold break-all">
                  {selectedFile.name}
                </h2>
                <p className="text-gray-400 mt-2">
                  {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB
                </p>
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    removeFile();
                  }}
                  className="mt-4 text-red-400 hover:text-red-300 text-sm"
                >
                  Remove file
                </button>
              </div>
            )}
          </label>

          {/* Settings */}
          <div className="grid lg:grid-cols-2 gap-6 mt-8">
            <div className="bg-white/5 border border-white/10 rounded-2xl p-6">
              <div className="flex items-center gap-3 mb-5">
                <FaMagic className="text-purple-400" />
                <h3 className="text-xl font-bold">Resize Settings</h3>
              </div>

              <label className="block text-sm text-gray-300 mb-3">
                Presentation Size
              </label>

              <select
                value={resizeMode}
                onChange={(e) => setResizeMode(e.target.value)}
                className="w-full bg-black/40 border border-white/10 rounded-xl p-3 outline-none focus:border-purple-500"
              >
                <option value="16:9">16:9 Widescreen</option>
                <option value="4:3">4:3 Standard</option>
                <option value="A4-landscape">A4 Landscape</option>
                <option value="A4-portrait">A4 Portrait</option>
                <option value="custom">Custom Size</option>
              </select>

              {resizeMode === "custom" && (
                <div className="grid grid-cols-2 gap-4 mt-5">
                  <div>
                    <label className="block text-sm text-gray-400 mb-2">
                      Width (inches)
                    </label>
                    <input
                      type="number"
                      min="0.1"
                      max="56"
                      step="0.001"
                      value={customWidth}
                      onChange={(e) => setCustomWidth(e.target.value)}
                      className="w-full bg-black/40 border border-white/10 rounded-xl p-3 outline-none focus:border-purple-500"
                    />
                  </div>

                  <div>
                    <label className="block text-sm text-gray-400 mb-2">
                      Height (inches)
                    </label>
                    <input
                      type="number"
                      min="0.1"
                      max="56"
                      step="0.001"
                      value={customHeight}
                      onChange={(e) => setCustomHeight(e.target.value)}
                      className="w-full bg-black/40 border border-white/10 rounded-xl p-3 outline-none focus:border-purple-500"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="bg-gradient-to-br from-purple-600/20 to-pink-600/10 border border-white/10 rounded-2xl p-6">
              <h3 className="text-xl font-bold mb-5">Supported Sizes</h3>

              <div className="space-y-4">
                <div className="flex items-start gap-3">
                  <FaCheckCircle className="text-green-400 mt-1" />
                  <div>
                    <p className="font-semibold">16:9 Widescreen</p>
                    <p className="text-sm text-gray-400">13.333 × 7.5 inches</p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <FaCheckCircle className="text-green-400 mt-1" />
                  <div>
                    <p className="font-semibold">4:3 Standard</p>
                    <p className="text-sm text-gray-400">10 × 7.5 inches</p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <FaCheckCircle className="text-green-400 mt-1" />
                  <div>
                    <p className="font-semibold">A4 Landscape / Portrait</p>
                    <p className="text-sm text-gray-400">
                      11.693 × 8.268 / 8.268 × 11.693 inches
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <FaCheckCircle className="text-green-400 mt-1" />
                  <div>
                    <p className="font-semibold">Custom Size</p>
                    <p className="text-sm text-gray-400">Up to 56 × 56 inches</p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <button
            onClick={handleResize}
            disabled={loading || !selectedFile}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 disabled:opacity-50 disabled:cursor-not-allowed py-4 rounded-2xl font-bold text-lg hover:opacity-90 transition flex items-center justify-center gap-3"
          >
            {loading ? (
              <>
                <ClipLoader color="#fff" size={24} />
                <span>Resizing Presentation...</span>
              </>
            ) : (
              <>
                <FaMagic />
                <span>Resize PowerPoint</span>
              </>
            )}
          </button>

          {downloadUrl && (
            <div className="mt-8">
              <div className="bg-green-500/10 border border-green-500/20 rounded-2xl p-5 text-center">
                <FaCheckCircle className="text-green-400 text-4xl mx-auto mb-3" />
                <h3 className="text-xl font-bold">
                  Presentation Resized Successfully
                </h3>
                <p className="text-gray-400 mt-2">
                  Your resized PowerPoint is ready to download.
                </p>
              </div>

              <button
                onClick={handleDownload}
                className="w-full mt-5 bg-green-600 hover:bg-green-700 py-4 rounded-2xl font-bold text-lg transition flex items-center justify-center gap-3"
              >
                <FaDownload />
                Download Resized PPT
              </button>
            </div>
          )}

          <div className="mt-8 text-center text-sm text-gray-500">
            <p>
              Supported format: <span className="text-gray-300">.pptx</span>
            </p>
            <p className="mt-1">
              Slide canvas dimensions are updated directly in{" "}
              <code>ppt/presentation.xml</code> without modifying your original
              file.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
