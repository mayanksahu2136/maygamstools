import { BrowserRouter, Routes, Route } from "react-router-dom";
import { Toaster } from "react-hot-toast";

import Home from "./pages/Home";
import ImgToPdf from "./pages/ImgToPdf";
import PdfToImg from "./pages/PdfToImg";
import ImageResizer from "./pages/ImageResizer";
import ImageCompressor from "./pages/ImageCompressor";
import ImageConverter from "./pages/ImageConverter";
import BackgroundRemover from "./pages/BackgroundRemover";
import PhotoEnhancer from "./pages/PhotoEnhancer";
import PptResizer from "./pages/PptResizer";

function App() {
  return (
    <BrowserRouter>
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            background: "#111827",
            color: "#ffffff",
            border: "1px solid rgba(255, 255, 255, 0.12)",
          },
        }}
      />

      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/tools/image-to-pdf" element={<ImgToPdf />} />
        <Route path="/tools/pdf-to-image" element={<PdfToImg />} />
        <Route path="/tools/image-resizer" element={<ImageResizer />} />
        <Route path="/tools/image-compressor" element={<ImageCompressor />} />
        <Route path="/tools/image-converter" element={<ImageConverter />} />
        <Route path="/tools/photo-enhancer" element={<PhotoEnhancer />} />
        <Route path="/tools/background-remover" element={<BackgroundRemover />} />
        <Route path="/ppt-resizer" element={<PptResizer />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
