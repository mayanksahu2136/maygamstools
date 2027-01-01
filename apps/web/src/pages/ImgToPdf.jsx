import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FaArrowDown, FaArrowLeft, FaArrowUp, FaDownload, FaFilePdf, FaTrash } from "react-icons/fa";
import { ClipLoader } from "react-spinners";
import toast from "react-hot-toast";
import StatusSteps from "../components/StatusSteps";
import { IS_AWS } from "../config";
import { apiFetch, apiJson, parseApiError, uploadFileToS3 } from "../utils/apiClient";
import {
  MAX_EDGE_JPG_PDF_TOTAL,
  MAX_IMAGE_SIZE,
  MAX_IMG_TO_PDF_FILES,
  convertImagesToPdf,
  formatBytes,
  getBaseName,
  getExtension,
} from "../utils/fileProcessors";

const ALLOWED_EXTS = [".jpg", ".jpeg", ".png", ".webp"];

export default function ImgToPdf() {
  const [items, setItems] = useState([]); // { id, file, url }
  const [pageSize, setPageSize] = useState("fit");
  const [orientation, setOrientation] = useState("auto");
  const [status, setStatus] = useState("idle");
  const [statusMsg, setStatusMsg] = useState("");
  const [downloadResult, setDownloadResult] = useState(null);

  useEffect(() => {
    return () => {
      items.forEach((item) => URL.revokeObjectURL(item.url));
    };
  }, [items]);

  useEffect(() => {
    return () => {
      if (downloadResult?.isBlobUrl && downloadResult.url) {
        URL.revokeObjectURL(downloadResult.url);
      }
    };
  }, [downloadResult]);

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    if (items.length + files.length > MAX_IMG_TO_PDF_FILES) {
      toast.error(`Maximum ${MAX_IMG_TO_PDF_FILES} images allowed`);
      e.target.value = "";
      return;
    }

    const added = [];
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
      added.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        url: URL.createObjectURL(file),
      });
    }

    setItems((prev) => [...prev, ...added]);
    setDownloadResult(null);
    setStatus("idle");
    e.target.value = "";
  };

  const moveItem = (index, delta) => {
    setItems((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const removeItem = (index) => {
    setItems((prev) => {
      const target = prev[index];
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((_, idx) => idx !== index);
    });
  };

  const handleConvert = async () => {
    if (!items.length) {
      toast.error("Please select at least one image");
      return;
    }

    const files = items.map((i) => i.file);
    const outName = `${getBaseName(files[0].name, "images")}.pdf`;

    try {
      if (downloadResult?.isBlobUrl && downloadResult.url) {
        URL.revokeObjectURL(downloadResult.url);
      }
      setDownloadResult(null);

      if (IS_AWS) {
        setStatus("uploading");
        const keys = [];
        for (let i = 0; i < files.length; i++) {
          setStatusMsg(`Uploading image ${i + 1} of ${files.length} to S3...`);
          keys.push(await uploadFileToS3(files[i], "image"));
        }
        setStatus("processing");
        setStatusMsg("Generating ordered PDF on AWS Lambda...");
        const data = await apiJson("/documents/images-to-pdf", {
          keys,
          filename: outName,
          page_size: pageSize,
          orientation,
        });
        setDownloadResult({
          url: data.download_url,
          filename: data.filename,
          sizeBytes: data.size_bytes,
          pageCount: data.page_count,
          isBlobUrl: false,
        });
      } else {
        setStatus("processing");
        const allJpeg = files.every((f) => {
          const ext = getExtension(f.name);
          return ext === ".jpg" || ext === ".jpeg";
        });
        const totalBytes = files.reduce((sum, f) => sum + f.size, 0);

        let blob;
        if (pageSize === "fit" && allJpeg && totalBytes <= MAX_EDGE_JPG_PDF_TOTAL) {
          setStatusMsg("Embedding JPEG images via Cloudflare Worker API...");
          const formData = new FormData();
          files.forEach((f) => formData.append("files", f));
          const response = await apiFetch("/img-to-pdf", { method: "POST", body: formData });
          if (!response.ok) {
            throw new Error(await parseApiError(response, "Conversion failed"));
          }
          blob = await response.blob();
        } else {
          setStatusMsg("Building multi-page PDF in browser via pdf-lib...");
          blob = await convertImagesToPdf(files, { pageSize, orientation });
        }

        const url = URL.createObjectURL(blob);
        setDownloadResult({
          url,
          filename: outName,
          sizeBytes: blob.size,
          pageCount: files.length,
          isBlobUrl: true,
        });
      }

      setStatus("completed");
      setStatusMsg(`PDF generated with ${files.length} page(s).`);
      toast.success("PDF ready to download!");
    } catch (error) {
      console.error(error);
      setStatus("failed");
      setStatusMsg(error.message || "Conversion failed");
      toast.error(error.message || "Conversion failed");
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

        <h1 className="text-4xl font-bold text-center mb-3">
          Image to PDF Converter
        </h1>

        <p className="text-center text-gray-400 mb-3">
          Combine and reorder JPG, PNG, and WebP images into a properly sized PDF.
        </p>

        <p className="text-center text-xs text-green-400 mb-10">
          {IS_AWS
            ? "Powered by AWS Lambda (Pillow EXIF-aware) + private S3 storage."
            : "JPEGs (fit mode) use /api/img-to-pdf; PNG/WebP/A4/Letter use pdf-lib in your browser."}
        </p>

        <div className="bg-white/5 border border-white/10 rounded-3xl p-6 md:p-8">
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
            <FaFilePdf className="text-5xl mx-auto mb-3 text-red-400" />
            <h2 className="text-xl font-bold mb-1">
              {items.length ? "Add More Images" : "Upload Images"}
            </h2>
            <p className="text-gray-400 text-sm">
              Select up to 50 JPG, PNG, or WebP images (max 20 MB each)
            </p>
          </label>

          {items.length > 0 && (
            <div className="mt-6 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
              {items.map((item, idx) => (
                <div
                  key={item.id}
                  className="bg-black/40 border border-white/10 rounded-2xl p-2 flex flex-col"
                >
                  <img
                    src={item.url}
                    alt={`Page ${idx + 1}`}
                    className="w-full h-28 object-cover rounded-xl mb-2"
                  />
                  <p className="text-xs text-gray-300 truncate mb-2">
                    {idx + 1}. {item.file.name}
                  </p>
                  <div className="flex items-center justify-between gap-1 mt-auto">
                    <button
                      type="button"
                      onClick={() => moveItem(idx, -1)}
                      disabled={idx === 0}
                      className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30"
                      title="Move earlier"
                    >
                      <FaArrowUp className="text-xs" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveItem(idx, 1)}
                      disabled={idx === items.length - 1}
                      className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30"
                      title="Move later"
                    >
                      <FaArrowDown className="text-xs" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeItem(idx)}
                      className="p-1.5 rounded-lg bg-red-500/20 text-red-300 hover:bg-red-500/30"
                      title="Remove"
                    >
                      <FaTrash className="text-xs" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Page Settings */}
          <div className="grid sm:grid-cols-2 gap-4 mt-8">
            <div>
              <label className="block text-sm text-gray-400 mb-2">Page Size</label>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(e.target.value)}
                className="w-full bg-black/30 border border-white/10 p-3.5 rounded-xl"
              >
                <option value="fit">Fit to Image</option>
                <option value="a4">A4</option>
                <option value="letter">US Letter</option>
              </select>
            </div>
            <div>
              <label className="block text-sm text-gray-400 mb-2">Orientation</label>
              <select
                value={orientation}
                disabled={pageSize === "fit"}
                onChange={(e) => setOrientation(e.target.value)}
                className="w-full bg-black/30 border border-white/10 p-3.5 rounded-xl disabled:opacity-40"
              >
                <option value="auto">Auto (match image)</option>
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
              </select>
            </div>
          </div>

          <button
            onClick={handleConvert}
            disabled={status === "uploading" || status === "processing" || !items.length}
            className="w-full mt-8 bg-gradient-to-r from-purple-500 to-pink-500 py-4 rounded-2xl font-bold text-lg flex items-center justify-center gap-3 disabled:opacity-50"
          >
            {status === "uploading" || status === "processing" ? (
              <>
                <ClipLoader color="#fff" size={22} />
                <span>{status === "uploading" ? "Uploading..." : "Generating PDF..."}</span>
              </>
            ) : (
              "Convert to PDF"
            )}
          </button>

          <StatusSteps status={status} message={statusMsg} />

          {downloadResult && (
            <a
              href={downloadResult.url}
              download={downloadResult.filename}
              className="w-full mt-6 bg-green-600 hover:bg-green-700 py-4 rounded-2xl font-bold text-lg transition flex items-center justify-center gap-3"
            >
              <FaDownload />
              Download PDF ({downloadResult.pageCount} page
              {downloadResult.pageCount === 1 ? "" : "s"} • {formatBytes(downloadResult.sizeBytes)})
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
