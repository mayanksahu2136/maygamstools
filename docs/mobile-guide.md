# Mobile App Guide (`apps/mobile`)

`apps/mobile` is an independently buildable **React Native + Expo (TypeScript)** foundation for Android and iOS that connects to the **exact same `/api/v1/*` backend** as `apps/web`. Zero image, PDF, PPTX, or AI processing logic is duplicated inside the mobile app.

## Local Setup

```bash
cd apps/mobile
cp .env.example .env
# Edit EXPO_PUBLIC_API_URL to your deployed AWS API Gateway URL
# (Android emulator localhost FastAPI wrapper: http://10.0.2.2:8000)
npm install
npm run typecheck
npm start
```

## Capabilities Prepared

- **Gallery & Camera Picker** (`expo-image-picker`) for all image & AI tools (including multi-select for Image to PDF).
- **Document Picker** (`expo-document-picker`) for PDF and `.pptx` uploads.
- **Direct S3 Presigned POST Upload** (`expo-file-system` `createUploadTask`) with live upload progress callbacks — never passes large files through API Gateway.
- **Async Job Polling** (`pollJobStatus`) for Background Remover and AI Photo Enhancer with progress percentage updates.
- **Download & Native Share Sheet** (`expo-file-system` + `expo-sharing`).
- **Secure Token Storage** (`expo-secure-store`) for JWT access & refresh tokens with automatic token refresh on `401`.

## Local Backend for Mobile Development

Run the FastAPI wrapper exposing the exact same Lambda handler:

```bash
pip install -r backend/requirements-api.txt
uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000
```

## Production Note

When the AWS Core backend is deployed, set `EXPO_PUBLIC_API_URL` in EAS Build / `.env` to the exact same `ApiUrl` output configured for `apps/web` (`VITE_API_URL`). Both platforms share one S3 bucket, one auth store, and one set of processing engines.
