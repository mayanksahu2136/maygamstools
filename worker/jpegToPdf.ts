export interface JpegInfo {
  bytes: Uint8Array;
  width: number;
  height: number;
  colorSpace: "/DeviceGray" | "/DeviceRGB" | "/DeviceCMYK";
}

const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2]);

export function parseJpegHeader(bytes: Uint8Array): JpegInfo {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error("Invalid JPEG file: missing SOI marker");
  }

  let offset = 2;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  while (offset < bytes.length - 1) {
    if (bytes[offset] !== 0xff) {
      throw new Error("Invalid JPEG structure: expected marker prefix");
    }

    // Skip fill bytes (0xFF)
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset++;
    }
    if (offset >= bytes.length) {
      break;
    }

    const marker = bytes[offset++];

    // Standalone markers without length
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      continue;
    }

    if (offset + 2 > bytes.length) {
      break;
    }

    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) {
      throw new Error("Invalid JPEG structure: truncated segment");
    }

    if (SOF_MARKERS.has(marker)) {
      if (segmentLength < 8) {
        throw new Error("Invalid JPEG SOF segment");
      }
      const height = view.getUint16(offset + 3, false);
      const width = view.getUint16(offset + 5, false);
      const components = bytes[offset + 7];

      if (width <= 0 || height <= 0) {
        throw new Error("Invalid JPEG dimensions");
      }

      const colorSpace: JpegInfo["colorSpace"] =
        components === 1
          ? "/DeviceGray"
          : components === 4
            ? "/DeviceCMYK"
            : "/DeviceRGB";

      return { bytes, width, height, colorSpace };
    }

    // Start of scan — stop scanning headers
    if (marker === 0xda) {
      break;
    }

    offset += segmentLength;
  }

  throw new Error("Unsupported or corrupted JPEG: could not read image dimensions");
}

function concatChunks(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Wraps one or more raw JPEG byte buffers directly into a valid PDF 1.4 document
 * using /Filter /DCTDecode (zero decoding or re-encoding — minimal Worker CPU usage).
 */
export function buildPdfFromJpegs(images: JpegInfo[]): Uint8Array<ArrayBuffer> {
  if (images.length === 0) {
    throw new Error("At least one JPEG image is required");
  }

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // object 0 is the free head entry
  let position = 0;

  const pushBytes = (data: Uint8Array) => {
    chunks.push(data);
    position += data.byteLength;
  };
  const pushStr = (text: string) => pushBytes(encoder.encode(text));

  // PDF header with binary comment bytes
  pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");

  // Object allocation:
  // 1 = Catalog
  // 2 = Pages
  // For each image i (0..n-1):
  //   pageObj     = 3 + i * 3
  //   contentObj  = 4 + i * 3
  //   imageObj    = 5 + i * 3
  const pageIds = images.map((_, i) => 3 + i * 3);
  const totalObjects = 2 + images.length * 3;

  // 1: Catalog
  offsets.push(position);
  pushStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // 2: Pages
  offsets.push(position);
  pushStr(
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${images.length} >>\nendobj\n`
  );

  // Convert pixels to PDF points at 100 DPI (matching legacy backend resolution=100.0)
  const DPI = 100;

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const pageObj = 3 + i * 3;
    const contentObj = 4 + i * 3;
    const imageObj = 5 + i * 3;
    const widthPt = Number(((img.width * 72) / DPI).toFixed(2));
    const heightPt = Number(((img.height * 72) / DPI).toFixed(2));
    const imgName = `/Im${i}`;

    // Page object
    offsets.push(position);
    pushStr(
      `${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] /Resources << /XObject << ${imgName} ${imageObj} 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`
    );

    // Content stream drawing image to fill page
    const drawStream = `q\n${widthPt} 0 0 ${heightPt} 0 0 cm\n${imgName} Do\nQ\n`;
    const drawBytes = encoder.encode(drawStream);
    offsets.push(position);
    pushStr(
      `${contentObj} 0 obj\n<< /Length ${drawBytes.byteLength} >>\nstream\n`
    );
    pushBytes(drawBytes);
    pushStr("endstream\nendobj\n");

    // Image XObject embedding raw JPEG bytes
    const decodeEntry =
      img.colorSpace === "/DeviceCMYK" ? " /Decode [1 0 1 0 1 0 1 0]" : "";
    offsets.push(position);
    pushStr(
      `${imageObj} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace ${img.colorSpace} /BitsPerComponent 8 /Filter /DCTDecode${decodeEntry} /Length ${img.bytes.byteLength} >>\nstream\n`
    );
    pushBytes(img.bytes);
    pushStr("\nendstream\nendobj\n");
  }

  // Xref table
  const xrefOffset = position;
  pushStr(`xref\n0 ${totalObjects + 1}\n`);
  pushStr("0000000000 65535 f \n");
  for (let i = 1; i <= totalObjects; i++) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }

  // Trailer
  pushStr(
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return concatChunks(chunks);
}
