import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowLeft, FaDownload, FaFilePdf } from "react-icons/fa";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import StatusSteps from "../components/StatusSteps";
import { IS_AWS } from "../config";
import { apiJson, uploadFileToS3 } from "../utils/apiClient";
import {
  MAX_PDF_SIZE,
  convertPdfToImages,
  formatBytes,
  getExtension,
} from "../utils/fileProcessors";

export default function PdfToImg() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [imageFormat, setImageFormat] = useState("png");
  const [dpi, setDpi] = useState("150");
  const [images, setImages] = useState([]);
  const [status, setStatus] = useState("idle");
  const [statusMsg, setStatusMsg] = useState("");

  useEffect(() => {
    return () => {
      images.forEach((img) => {
        if (img.isBlobUrl && img.url) URL.revokeObjectURL(img.url);
      });
    };
  }, [images]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (getExtension(file.name) !== ".pdf" && file.type !== "application/pdf") {
      toast.error("Only PDF files are allowed");
      e.target.value = "";
      return;
    }
    if (file.size > MAX_PDF_SIZE) {
      toast.error("PDF exceeds 50MB limit");
      e.target.value = "";
      return;
    }

    setImages((prev) => {
      prev.forEach((img) => {
        if (img.isBlobUrl && img.url) URL.revokeObjectURL(img.url);
      });
      return [];
    });
    setSelectedFile(file);
    setStatus("idle");
    setStatusMsg("");
  };

  const handleConvert = async () => {
    if (!selectedFile) {
      toast.error("Please select a PDF file");
      return;
    }

    try {
      setImages((prev) => {
        prev.forEach((img) => {
          if (img.isBlobUrl && img.url) URL.revokeObjectURL(img.url);
        });
        return [];
      });

      if (IS_AWS) {
        setStatus("uploading");
        setStatusMsg("Uploading PDF to private S3 storage...");
        const key = await uploadFileToS3(selectedFile, "pdf");

        setStatus("processing");
        setStatusMsg("Rendering PDF pages on AWS Lambda (PyMuPDF)...");
        const data = await apiJson("/documents/pdf-to-images", {
          key,
          filename: selectedFile.name,
          format: imageFormat,
          dpi: Number(dpi),
        });

        setImages(
          (data.images || []).map((img) => ({
            page: img.page,
            filename: img.filename,
            url: img.download_url,
            width: img.width,
            height: img.height,
            sizeBytes: img.size_bytes,
            isBlobUrl: false,
          }))
        );
        setStatus("completed");
        setStatusMsg(`Rendered ${data.total_pages} page(s) at ${data.dpi} DPI.`);
        toast.success(`${data.total_pages} page(s) converted successfully`);
      } else {
        setStatus("processing");
        setStatusMsg("Opening PDF...");
        const result = await convertPdfToImages(
          selectedFile,
          imageFormat,
          Number(dpi),
          (current, total) => setStatusMsg(`Rendering page ${current} of ${total}...`)
        );
        setImages(result.images.map((img) => ({ ...img, isBlobUrl: true })));
        setStatus("completed");
        setStatusMsg(`Rendered ${result.totalPages} page(s) at ${result.dpi} DPI.`);
        toast.success(`${result.totalPages} page(s) converted successfully`);
      }
    } catch (error) {
      console.error(error);
      setStatus("failed");
      setStatusMsg(error.message || "Conversion failed");
      toast.error(error.message || "Conversion failed");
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

        <h1 className="text-4xl font-bold text-center mb-3">
          PDF to Image Converter
        </h1>

        <p className="text-center text-gray-400 mb-3">
          Convert single-page or multi-page PDF files into PNG, JPG or JPEG images.
        </p>

        <p className="text-center text-xs text-green-400 mb-10">
          {IS_AWS
            ? "Powered by AWS Lambda (PyMuPDF) + private S3 temporary storage."
            : "Processed privately in your browser using bundled PDF.js."}
        </p>

        <div className="bg-white/5 border border-white/10 rounded-3xl p-6 md:p-8">
          <div className="grid sm:grid-cols-2 gap-4 mb-6">
            <select
              value={imageFormat}
              onChange={(e) => setImageFormat(e.target.value)}
              className="w-full p-3.5 rounded-xl bg-black/50 border border-white/10"
            >
              <option value="png">PNG (Lossless)</option>
              <option value="jpg">JPG</option>
              <option value="jpeg">JPEG</option>
            </select>

            <select
              value={dpi}
              onChange={(e) => setDpi(e.target.value)}
              className="w-full p-3.5 rounded-xl bg-black/50 border border-white/10"
            >
              <option value="100">100 DPI (Fast / Small)</option>
              <option value="150">150 DPI (Balanced)</option>
              <option value="200">200 DPI (High Quality)</option>
              <option value="300">300 DPI (Print Quality)</option>
            </select>
          </div>

          <label
            htmlFor="pdfUpload"
            className="border-2 border-dashed border-white/20 rounded-3xl p-10 flex flex-col items-center justify-center cursor-pointer hover:bg-white/5 transition"
          >
            <input
              type="file"
              id="pdfUpload"
              className="hidden"
              accept=".pdf,application/pdf"
              onChange={handleFileChange}
            />

            {selectedFile ? (
              <div className="flex flex-col items-center">
                <div className="text-7xl mb-4">📄</div>
                <p className="text-lg font-semibold break-all text-center">
                  {selectedFile.name}
                </p>
                <p className="text-sm text-gray-400 mt-2">
                  {formatBytes(selectedFile.size)}
                </p>
              </div>
            ) : (
              <div className="text-center">
                <FaFilePdf className="text-6xl mx-auto mb-4 text-red-400" />
                <h2 className="text-2xl font-bold mb-2">Upload PDF</h2>
                <p className="text-gray-400">
                  Click here to select a PDF file (max 50 MB, 100 pages)
                </p>
              </div>
            )}
          </label>

          <button
            onClick={handleConvert}
            disabled={status === "uploading" || status === "processing" || !selectedFile}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3 disabled:opacity-50"
          >
            {status === "uploading" || status === "processing" ? (
              <>
                <ClipLoader color="#ffffff" size={22} />
                <span>{status === "uploading" ? "Uploading..." : "Converting..."}</span>
              </>
            ) : (
              "Convert to Images"
            )}
          </button>

          <StatusSteps status={status} message={statusMsg} />
        </div>

        {images.length > 0 && (
          <div className="mt-10">
            <h2 className="text-3xl font-bold mb-6">
              Converted Pages ({images.length})
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {images.map((img) => (
                <div
                  key={img.page}
                  className="bg-white/5 border border-white/10 rounded-2xl p-4"
                >
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="font-semibold">Page {img.page}</h3>
                    <span className="text-xs text-gray-400">
                      {img.width}×{img.height} • {formatBytes(img.sizeBytes)}
                    </span>
                  </div>

                  <img
                    src={img.url}
                    alt={`Page ${img.page}`}
                    className="w-full rounded-xl border border-white/10 bg-white"
                  />

                  <a
                    href={img.url}
                    download={img.filename}
                    className="mt-4 bg-purple-600 hover:bg-purple-700 py-2 rounded-xl font-semibold transition flex items-center justify-center gap-2"
                  >
                    <FaDownload className="text-sm" />
                    Download
                  </a>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
