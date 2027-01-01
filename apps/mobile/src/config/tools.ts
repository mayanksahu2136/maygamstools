export interface MobileToolSpec {
  id: string;
  name: string;
  apiEndpoint: string;
  category: "image" | "pdf" | "pptx";
  multiple?: boolean;
  async: boolean;
  badge: string;
  description: string;
}

export const MOBILE_TOOLS: MobileToolSpec[] = [
  {
    id: "image-resizer",
    name: "Image Resizer",
    apiEndpoint: "/images/resize",
    category: "image",
    async: false,
    badge: "Core",
    description: "Resize by dimensions, aspect lock, percentage, social presets, or target KB/MB.",
  },
  {
    id: "image-compressor",
    name: "Image Compressor",
    apiEndpoint: "/images/compress",
    category: "image",
    async: false,
    badge: "Core",
    description: "Compress JPG and WebP images by quality or exact target KB/MB.",
  },
  {
    id: "image-converter",
    name: "Image Converter",
    apiEndpoint: "/images/convert",
    category: "image",
    async: false,
    badge: "Core",
    description: "Convert between JPG, PNG, and WebP with proper alpha handling.",
  },
  {
    id: "image-to-pdf",
    name: "Image to PDF",
    apiEndpoint: "/documents/images-to-pdf",
    category: "image",
    multiple: true,
    async: false,
    badge: "Core",
    description: "Combine multiple images into a single A4, Letter, or auto-fit PDF.",
  },
  {
    id: "pdf-to-images",
    name: "PDF to Images",
    apiEndpoint: "/documents/pdf-to-images",
    category: "pdf",
    async: false,
    badge: "Core",
    description: "Render single or multi-page PDFs to PNG/JPG at 100–300 DPI.",
  },
  {
    id: "ppt-resizer",
    name: "PPT Resizer",
    apiEndpoint: "/documents/resize-pptx",
    category: "pptx",
    async: false,
    badge: "Core",
    description: "Resize .pptx presentations to 16:9, 4:3, or custom dimensions.",
  },
  {
    id: "background-remover",
    name: "Background Remover",
    apiEndpoint: "/ai/remove-background",
    category: "image",
    async: true,
    badge: "AI",
    description: "ONNX segmentation (U2NetP / ISNet) with transparent, white, or custom background.",
  },
  {
    id: "photo-enhancer",
    name: "AI Photo Enhancer",
    apiEndpoint: "/ai/enhance-photo",
    category: "image",
    async: true,
    badge: "AI",
    description: "Real-ESRGAN x4plus ONNX 2x/4x upscaling with optional GFPGAN v1.4 face restoration.",
  },
];
