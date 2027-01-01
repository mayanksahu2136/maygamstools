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
import StatusSteps from "../components/StatusSteps";
import { IS_AWS } from "../config";
import { apiFetch, apiJson, parseApiError, uploadFileToS3 } from "../utils/apiClient";
import {
  MAX_PPTX_EDGE_SIZE,
  MAX_PPTX_SIZE,
  formatBytes,
  getBaseName,
  getExtension,
  resizePptxClient,
} from "../utils/fileProcessors";

export default function PptResizer() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [resizeMode, setResizeMode] = useState("16:9");
  const [customWidth, setCustomWidth] = useState("13.333");
  const [customHeight, setCustomHeight] = useState("7.5");
  const [status, setStatus] = useState("idle");
  const [statusMsg, setStatusMsg] = useState("");
  const [result, setResult] = useState(null);

  useEffect(() => {
    return () => {
      if (result?.isBlobUrl && result.url) URL.revokeObjectURL(result.url);
    };
  }, [result]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (getExtension(file.name) !== ".pptx") {
      toast.error("Please upload a .pptx PowerPoint file");
      e.target.value = "";
      return;
    }
    if (file.size > MAX_PPTX_SIZE) {
      toast.error("Maximum file size is 50 MB");
      e.target.value = "";
      return;
    }

    if (result?.isBlobUrl && result.url) URL.revokeObjectURL(result.url);
    setSelectedFile(file);
    setResult(null);
    setStatus("idle");
    setStatusMsg("");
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
      toast.error("Please enter valid dimensions");
      return;
    }
    if (widthNum > 56 || heightNum > 56) {
      toast.error("Maximum dimension is 56 inches");
      return;
    }

    const outName = `${getBaseName(selectedFile.name, "presentation")}_resized.pptx`;

    try {
      if (result?.isBlobUrl && result.url) URL.revokeObjectURL(result.url);
      setResult(null);

      if (IS_AWS) {
        setStatus("uploading");
        setStatusMsg("Uploading presentation to private S3 storage...");
        const key = await uploadFileToS3(selectedFile, "pptx");

        setStatus("processing");
        setStatusMsg("Resizing slides via python-pptx & verifying ZIP integrity...");
        const data = await apiJson("/documents/resize-pptx", {
          key,
          filename: selectedFile.name,
          width: widthNum,
          height: heightNum,
        });

        setResult({
          url: data.download_url,
          filename: data.filename,
          sizeBytes: data.size_bytes,
          slideCount: data.slide_count,
          isBlobUrl: false,
        });
      } else {
        setStatus("processing");
        let blob;
        if (selectedFile.size <= MAX_PPTX_EDGE_SIZE) {
          setStatusMsg("Resizing slide XML via Cloudflare Worker API...");
          const formData = new FormData();
          formData.append("file", selectedFile);
          formData.append("width", dimensions.width);
          formData.append("height", dimensions.height);
          const response = await apiFetch("/ppt-resizer", { method: "POST", body: formData });
          if (!response.ok) {
            throw new Error(await parseApiError(response, "PowerPoint resizing failed"));
          }
          blob = await response.blob();
        } else {
          setStatusMsg("Resizing presentation in browser via JSZip...");
          blob = await resizePptxClient(selectedFile, widthNum, heightNum);
        }

        setResult({
          url: URL.createObjectURL(blob),
          filename: outName,
          sizeBytes: blob.size,
          isBlobUrl: true,
        });
      }

      setStatus("completed");
      setStatusMsg(`Resized to ${widthNum} × ${heightNum} inches.`);
      toast.success("PowerPoint resized successfully!");
    } catch (error) {
      console.error("PPT resize error:", error);
      setStatus("failed");
      setStatusMsg(error.message || "PowerPoint resizing failed");
      toast.error(error.message || "PowerPoint resizing failed");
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

        <div className="text-center mb-10">
          <div className="flex justify-center mb-5">
            <div className="bg-orange-500/10 border border-orange-500/20 p-5 rounded-3xl">
              <FaFilePowerpoint className="text-5xl text-orange-400" />
            </div>
          </div>

          <h1 className="text-4xl md:text-5xl font-bold mb-4">PPT Resizer</h1>

          <p className="text-gray-400 max-w-2xl mx-auto">
            Resize PowerPoint presentations to widescreen, standard, A4, or
            custom sizes while preserving slides, images, media, and XML relationships.
          </p>

          <p className="text-xs text-green-400 mt-3">
            {IS_AWS
              ? "Powered by AWS Lambda (python-pptx with ZIP CRC verification) + private S3 (max 50 MB)."
              : "Files ≤ 10 MB resize via /api/ppt-resizer; files 10–50 MB resize in browser via JSZip."}
          </p>
        </div>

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
                <p className="text-gray-400 text-center">Click to select a .pptx file</p>
                <p className="text-sm text-gray-500 mt-2">Maximum file size: 50 MB</p>
              </>
            ) : (
              <div className="text-center">
                <FaFilePowerpoint className="text-6xl text-orange-400 mx-auto mb-5" />
                <h2 className="text-xl font-bold break-all">{selectedFile.name}</h2>
                <p className="text-gray-400 mt-2">{formatBytes(selectedFile.size)}</p>
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    setSelectedFile(null);
                    setResult(null);
                    setStatus("idle");
                  }}
                  className="mt-4 text-red-400 hover:text-red-300 text-sm"
                >
                  Remove file
                </button>
              </div>
            )}
          </label>

          <div className="grid lg:grid-cols-2 gap-6 mt-8">
            <div className="bg-white/5 border border-white/10 rounded-2xl p-6">
              <div className="flex items-center gap-3 mb-5">
                <FaMagic className="text-purple-400" />
                <h3 className="text-xl font-bold">Resize Settings</h3>
              </div>

              <label className="block text-sm text-gray-300 mb-3">Presentation Size</label>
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
                    <label className="block text-sm text-gray-400 mb-2">Width (inches)</label>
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
                    <label className="block text-sm text-gray-400 mb-2">Height (inches)</label>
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
                {[
                  ["16:9 Widescreen", "13.333 × 7.5 inches"],
                  ["4:3 Standard", "10 × 7.5 inches"],
                  ["A4 Landscape / Portrait", "11.693 × 8.268 / 8.268 × 11.693 inches"],
                  ["Custom Size", "Up to 56 × 56 inches"],
                ].map(([label, dim]) => (
                  <div key={label} className="flex items-start gap-3">
                    <FaCheckCircle className="text-green-400 mt-1" />
                    <div>
                      <p className="font-semibold">{label}</p>
                      <p className="text-sm text-gray-400">{dim}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <button
            onClick={handleResize}
            disabled={status === "uploading" || status === "processing" || !selectedFile}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 disabled:opacity-50 disabled:cursor-not-allowed py-4 rounded-2xl font-bold text-lg hover:opacity-90 transition flex items-center justify-center gap-3"
          >
            {status === "uploading" || status === "processing" ? (
              <>
                <ClipLoader color="#fff" size={22} />
                <span>{status === "uploading" ? "Uploading..." : "Resizing..."}</span>
              </>
            ) : (
              <>
                <FaMagic />
                <span>Resize PowerPoint</span>
              </>
            )}
          </button>

          <StatusSteps status={status} message={statusMsg} />

          {result && (
            <div className="mt-8">
              <a
                href={result.url}
                download={result.filename}
                className="w-full bg-green-600 hover:bg-green-700 py-4 rounded-2xl font-bold text-lg transition flex items-center justify-center gap-3"
              >
                <FaDownload />
                Download Resized PPT ({formatBytes(result.sizeBytes)}
                {result.slideCount ? ` • ${result.slideCount} slides` : ""})
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
