# 🛠️ MayGamsTools

**MayGamsTools** is a modern, web-based toolkit for everyday file and image processing. It provides simple, fast, and user-friendly tools for converting, resizing, enhancing, and processing files directly from your browser.

🌐 **Live Website:** MayGamsTools
⚡ **Frontend:** React + Vite
🚀 **Backend:** FastAPI
☁️ **Frontend Hosting:** Vercel
☁️ **Backend Hosting:** Hugging Face Spaces / Render

---

## ✨ Available Tools

### 📄 PDF Tools

#### PDF → Image

Convert PDF pages into high-quality images.

* Supports PNG
* Supports JPG/JPEG
* Multi-page PDF support
* Page-wise image conversion
* Download converted images

#### Image → PDF

Convert one or multiple images into a PDF document.

* JPG
* PNG
* WEBP
* Multiple image support
* Easy PDF generation

---

### 🖼️ Image Tools

#### Image Resizer

Resize images according to your requirements.

* Custom width and height
* Image preview
* Quality preservation
* Easy download

#### Background Remover

Automatically remove the background from an image using AI.

* AI-powered background removal
* Supports common image formats
* Transparent background output
* Preview before download

#### AI Photo Enhancer

Enhance low-quality and blurry images using advanced AI models.

The tool is designed around:

* **Real-ESRGAN** for image upscaling and detail enhancement
* **GFPGAN** for face restoration
* Noise reduction
* Detail recovery
* 2× and 4× upscaling
* Optional face restoration

#### PPT Resizer

Resize PowerPoint presentations to different slide dimensions.

Supported sizes:

* 16:9 Widescreen
* 4:3 Standard
* A4 Landscape
* A4 Portrait
* Custom dimensions

Currently supports:

* `.pptx`

---

## 🚀 Features

* 🖥️ Modern responsive interface
* 📱 Mobile-friendly design
* ⚡ Fast file processing
* 🔒 Files are processed by the backend
* 🎨 Dark modern UI
* 📤 Drag/upload based workflow
* 👀 Preview processed files
* 📥 One-click downloads
* 🔔 User-friendly success/error notifications
* 🧩 Modular frontend and backend architecture
* 🤖 AI-powered image processing

---

## 🏗️ Project Architecture

```text
MayGamsTools
│
├── backend/
│   ├── main.py
│   │
│   ├── routers/
│   │   ├── background_remover.py
│   │   ├── image_resizer.py
│   │   ├── image_to_pdf.py
│   │   ├── pdf_to_image.py
│   │   ├── photo_enhancer.py
│   │   └── ppt_resizer.py
│   │
│   ├── services/
│   │   ├── file_service.py
│   │   ├── image_service.py
│   │   └── pdf_service.py
│   │
│   └── requirements.txt
│
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   ├── pages/
│   │   │   ├── Home.jsx
│   │   │   ├── BackgroundRemover.jsx
│   │   │   ├── ImageResizer.jsx
│   │   │   ├── ImgToPdf.jsx
│   │   │   ├── PdfToImg.jsx
│   │   │   ├── PhotoEnhancer.jsx
│   │   │   └── PptResizer.jsx
│   │   │
│   │   ├── App.jsx
│   │   ├── config.js
│   │   └── index.css
│   │
│   ├── package.json
│   └── vite.config.js
│
├── Dockerfile
└── README.md
```

---

## 💻 Tech Stack

### Frontend

* React 18
* Vite
* Tailwind CSS
* React Router
* Framer Motion
* React Hot Toast
* React Icons
* React Spinners

### Backend

* Python 3.11
* FastAPI
* Uvicorn
* Pillow
* python-pptx
* pdf2image
* Poppler
* rembg
* ONNX Runtime
* OpenCV
* NumPy
* PyTorch
* Real-ESRGAN
* GFPGAN

---

## 🔌 API Endpoints

The FastAPI backend currently provides endpoints such as:

```text
POST /img-to-pdf
POST /pdf-to-img
POST /image-resizer
POST /remove-background
POST /photo-enhancer
POST /ppt-resizer

GET /download/{filename}
```

API documentation is available through FastAPI Swagger:

```text
/docs
```

and OpenAPI:

```text
/openapi.json
```

---

## 🛠️ Run Locally

### 1. Clone the repository

```bash
git clone https://github.com/mayanksahu2136/maygamstools.git
cd maygamstools
```

---

### 2. Create Python virtual environment

```bash
python -m venv .venv
```

Activate it on Windows:

```powershell
.\.venv\Scripts\Activate.ps1
```

---

### 3. Install backend dependencies

```bash
pip install -r backend/requirements.txt
```

---

### 4. Start FastAPI

From the project root:

```bash
python -m uvicorn backend.main:app --reload
```

Backend will run at:

```text
http://127.0.0.1:8000
```

Swagger documentation:

```text
http://127.0.0.1:8000/docs
```

---

### 5. Start Frontend

Open another terminal:

```bash
cd frontend
npm install
npm run dev
```

The Vite development server will provide the frontend URL in the terminal.

---

## ⚙️ Environment Configuration

The frontend API URL is configured in:

```text
frontend/src/config.js
```

Example:

```javascript
export const API_URL = "http://127.0.0.1:8000";
```

For production, replace it with your deployed FastAPI backend URL.

---

## 📦 Deployment

### Frontend

The React/Vite frontend can be deployed on:

* Vercel
* Netlify
* GitHub Pages with appropriate configuration
* Other static hosting platforms

### Backend

The FastAPI backend can be deployed on:

* Hugging Face Spaces
* Render
* Docker-compatible hosting

The backend uses Uvicorn to serve the FastAPI application.

---

## 🤖 AI Processing

### Real-ESRGAN

Real-ESRGAN is used for image super-resolution and recovering image details during upscaling.

Typical workflow:

```text
Input Image
     ↓
Pre-processing
     ↓
Real-ESRGAN
     ↓
Upscaling / Detail Recovery
     ↓
Optional GFPGAN
     ↓
Enhanced Image
```

### GFPGAN

GFPGAN can be used to restore and improve facial details in photographs, especially when faces are blurry or low resolution.

---

## 🔐 Privacy

MayGamsTools is designed to process uploaded files through its backend.

Users should avoid uploading sensitive or confidential documents unless they understand the storage and processing policies of the deployed backend.

Production deployments should implement:

* Temporary file cleanup
* File size limits
* Input validation
* Secure file handling
* Rate limiting
* HTTPS
* Proper error handling

---

## 📈 Future Plans

More tools and improvements are planned:

* 🔄 Advanced image format converter
* 📑 PDF merger
* ✂️ PDF splitter
* 🔐 PDF password protection
* 🗜️ File compression
* 🖼️ Advanced image compression
* 🎨 AI image restoration
* 🧑 AI face enhancement
* 📊 Advanced PPT content scaling
* 📱 Better mobile experience
* ⚡ Performance improvements
* 🧹 Automatic temporary-file cleanup
* 🔐 Improved security
* 📊 Usage analytics

---

## 🤝 Contributing

Contributions, suggestions, and bug reports are welcome.

### Basic workflow

```bash
git checkout -b feature/new-tool

git add .

git commit -m "Add new tool"

git push origin feature/new-tool
```

Then create a Pull Request.

---

## 🐛 Bug Reports

If you find a problem, please provide:

1. Tool name
2. Input file type
3. Error message
4. Browser/device
5. Steps to reproduce
6. Console or backend logs if available

---

## 📜 License

This project is currently intended as a personal/educational project.

Add an explicit open-source license such as MIT before presenting the repository as an officially licensed open-source project.

---

## 👨‍💻 Developer

**Mayank Sahu**

Built with ❤️ using React, FastAPI, Python, and AI technologies.

---

## ⭐ Support

If you find **MayGamsTools** useful, consider giving the repository a ⭐ on GitHub.

---

### MayGamsTools

> **Convert. Resize. Enhance. Simplify.**
