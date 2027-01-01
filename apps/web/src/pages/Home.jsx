import ToolCard from "../components/ToolCard";
import { IS_AWS } from "../config";

export default function Home() {
  return (
    <div className="min-h-screen bg-black text-white">
      {/* Navbar */}
      <nav className="sticky top-0 z-50 border-b border-white/10 backdrop-blur-xl bg-black/50">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img src="/logo.png" alt="maygamstools" className="h-12" />
            <h1 className="text-xl font-bold">maygamstools</h1>
          </div>

          <a
            href="#tools"
            className="bg-white text-black px-5 py-2 rounded-full font-semibold"
          >
            Explore Tools
          </a>
        </div>
      </nav>

      {/* Hero */}
      <section className="relative px-6 py-28">
        <div className="absolute inset-0 flex justify-center pointer-events-none">
          <div className="w-[500px] h-[500px] bg-purple-500/20 blur-[150px] rounded-full"></div>
        </div>

        <div className="relative max-w-5xl mx-auto text-center">
          <p className="inline-block mb-6 text-xs uppercase tracking-widest px-4 py-1.5 rounded-full bg-purple-500/10 border border-purple-500/30 text-purple-300">
            {IS_AWS ? "AWS Serverless (ap-south-1)" : "Cloudflare Free Plan"}
          </p>

          <h1 className="text-5xl md:text-7xl font-black leading-tight">
            One Platform
            <span className="block bg-gradient-to-r from-purple-400 to-pink-500 bg-clip-text text-transparent">
              Unlimited Tools
            </span>
          </h1>

          <p className="text-gray-400 text-lg mt-8 max-w-2xl mx-auto">
            Convert PDFs, combine images, resize photos with social presets, and
            resize PowerPoint presentations — fast, private, and free.
          </p>

          <div className="flex flex-col sm:flex-row gap-4 justify-center mt-10">
            <a
              href="#tools"
              className="bg-white text-black px-8 py-4 rounded-full font-bold"
            >
              Explore Tools
            </a>
          </div>
        </div>
      </section>

      {/* Tools */}
      <section id="tools" className="max-w-7xl mx-auto px-6 py-20">
        <h2 className="text-4xl font-bold text-center mb-14">Featured Tools</h2>

        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
          <ToolCard
            title="Image to PDF"
            description="Reorder JPG, PNG & WEBP images into multi-page PDFs with A4/Letter sizing and orientation."
            path="/tools/image-to-pdf"
            status="Live"
          />

          <ToolCard
            title="PDF to Image"
            description="Convert single or multi-page PDFs into PNG, JPG or JPEG images with custom DPI."
            path="/tools/pdf-to-image"
            status="Live"
          />

          <ToolCard
            title="Image Resizer"
            description="Resize by dimensions, aspect lock, percentage, social media presets, or target size in JPG/PNG/WebP."
            path="/tools/image-resizer"
            status="Live"
          />

          <ToolCard
            title="Image Compressor"
            description="Reduce JPG and WebP file sizes by quality slider or exact target KB/MB."
            path="/tools/image-compressor"
            status="Live"
          />

          <ToolCard
            title="Image Converter"
            description="Convert seamlessly between JPG, PNG, and WebP formats with proper alpha handling."
            path="/tools/image-converter"
            status="Live"
          />

          <ToolCard
            title="PPT Resizer"
            description="Resize PowerPoint (.pptx) presentations to 16:9, 4:3, A4, or custom dimensions."
            path="/ppt-resizer"
            status="Live"
          />

          <ToolCard
            title="Photo Enhancer"
            description={
              IS_AWS
                ? "2x/4x upscaling with Real-ESRGAN ONNX, optional GFPGAN face restoration, denoise, and sharpening."
                : "Standard 2x/4x upscaling works. Real-ESRGAN & GFPGAN require AWS Lambda ONNX container."
            }
            path="/tools/photo-enhancer"
            status={IS_AWS ? "AWS AI" : "Partial"}
          />

          <ToolCard
            title="Background Remover"
            description={
              IS_AWS
                ? "ONNX segmentation (U2Netp / ISNet) with transparent PNG, white, or custom background colors."
                : "Requires ONNX Runtime segmentation, unavailable on Cloudflare Free Plan."
            }
            path="/tools/background-remover"
            status={IS_AWS ? "AWS AI" : "Free Plan Limit"}
          />
        </div>
      </section>

      {/* FAQ */}
      <section className="max-w-5xl mx-auto px-6 py-20">
        <h2 className="text-4xl font-bold text-center mb-14">
          Frequently Asked Questions
        </h2>

        <div className="space-y-6">
          <div className="bg-white/5 border border-white/10 rounded-3xl p-8">
            <h3 className="text-xl font-bold mb-3">Is maygamstools free?</h3>
            <p className="text-gray-400">
              Yes. It is designed strictly around free-tier serverless limits
              with zero paid subscriptions or third-party AI APIs.
            </p>
          </div>

          <div className="bg-white/5 border border-white/10 rounded-3xl p-8">
            <h3 className="text-xl font-bold mb-3">Are my files secure?</h3>
            <p className="text-gray-400">
              {IS_AWS
                ? "Files upload over HTTPS to a private S3 bucket via short-lived presigned URLs and are automatically deleted after processing and via a 1-day lifecycle rule."
                : "Files are never permanently stored. Tools run directly in your browser or statelessly through edge workers."}
            </p>
          </div>

          <div className="bg-white/5 border border-white/10 rounded-3xl p-8">
            <h3 className="text-xl font-bold mb-3">
              Which tools are currently active?
            </h3>
            <p className="text-gray-400">
              PDF to Image, Image to PDF, Image Resizer (with social presets,
              WebP/PNG/JPG, compression, and before/after preview), Image
              Compressor, Image Converter, and PPT Resizer are fully live. AI
              Background Removal and Real-ESRGAN / GFPGAN Photo Enhancement
              require the AWS ONNX Lambda worker stack to be deployed and
              enabled.
            </p>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-white/10 py-10 text-center text-gray-400">
        <img
          src="/logo.png"
          alt="maygamstools"
          className="h-14 mx-auto mb-4"
        />
        <p>All your digital tools in one place.</p>
        <p className="mt-4">© 2026 maygamstools</p>
      </footer>
    </div>
  );
}
