import { deflateSync, inflateSync } from "fflate";

const EMU_PER_INCH = 914400;
const EOCD_SIGNATURE = 0x06054b50;
const CEN_SIGNATURE = 0x02014b50;
const LOC_SIGNATURE = 0x04034b50;
const PRESENTATION_XML = "ppt/presentation.xml";

// Standard IEEE 802.3 CRC-32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.byteLength; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 65557);
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      return i;
    }
  }
  throw new Error("Invalid PPTX archive: end-of-central-directory record not found");
}

function concatChunks(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(new ArrayBuffer(total));
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

export function updatePresentationSlideSizeXml(
  xml: string,
  widthInches: number,
  heightInches: number
): string {
  const cx = Math.round(widthInches * EMU_PER_INCH);
  const cy = Math.round(heightInches * EMU_PER_INCH);

  const sldSzRegex = /<p:sldSz\b[^>]*\/?>/;
  const replacementTag = `<p:sldSz cx="${cx}" cy="${cy}" type="custom"/>`;

  if (sldSzRegex.test(xml)) {
    return xml.replace(sldSzRegex, replacementTag);
  }

  // Fallback: insert before closing </p:presentation> if <p:sldSz> was omitted
  if (xml.includes("</p:presentation>")) {
    return xml.replace("</p:presentation>", `${replacementTag}</p:presentation>`);
  }

  throw new Error("Invalid PPTX: ppt/presentation.xml is missing <p:presentation> root");
}

/**
 * Surgically updates only ppt/presentation.xml inside a .pptx ZIP archive.
 * All other entries (slides, media, themes, fonts) are copied compressed byte-for-byte
 * with zero recompression, keeping Cloudflare Workers CPU usage minimal.
 */
export function resizePptxSurgical(
  bytes: Uint8Array,
  widthInches: number,
  heightInches: number
): Uint8Array<ArrayBuffer> {
  if (bytes.byteLength < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error("Invalid PPTX file: missing ZIP signature");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes, view);

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const commentLen = view.getUint16(eocdOffset + 20, true);

  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("ZIP64 PPTX archives are not supported by the edge endpoint; use the browser converter");
  }

  if (cdOffset + cdSize > bytes.byteLength) {
    throw new Error("Invalid PPTX archive: corrupted central directory bounds");
  }

  const decoder = new TextDecoder("utf-8");
  const encoder = new TextEncoder();

  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let localWriteOffset = 0;
  let cdReadOffset = cdOffset;
  let foundPresentationXml = false;

  for (let i = 0; i < entryCount; i++) {
    if (cdReadOffset + 46 > bytes.byteLength || view.getUint32(cdReadOffset, true) !== CEN_SIGNATURE) {
      throw new Error("Invalid PPTX archive: malformed central directory entry");
    }

    const versionMadeBy = view.getUint16(cdReadOffset + 4, true);
    const versionNeeded = view.getUint16(cdReadOffset + 6, true);
    const origFlags = view.getUint16(cdReadOffset + 8, true);
    const origMethod = view.getUint16(cdReadOffset + 10, true);
    const modTime = view.getUint16(cdReadOffset + 12, true);
    const modDate = view.getUint16(cdReadOffset + 14, true);
    const origCrc = view.getUint32(cdReadOffset + 16, true);
    const origCompSize = view.getUint32(cdReadOffset + 20, true);
    const origUncompSize = view.getUint32(cdReadOffset + 24, true);
    const nameLen = view.getUint16(cdReadOffset + 28, true);
    const cdExtraLen = view.getUint16(cdReadOffset + 30, true);
    const cdCommentLen = view.getUint16(cdReadOffset + 32, true);
    const diskStart = view.getUint16(cdReadOffset + 34, true);
    const internalAttrs = view.getUint16(cdReadOffset + 36, true);
    const externalAttrs = view.getUint32(cdReadOffset + 38, true);
    const localHeaderOffset = view.getUint32(cdReadOffset + 42, true);

    const nameBytes = bytes.subarray(cdReadOffset + 46, cdReadOffset + 46 + nameLen);
    const cdExtraBytes = bytes.subarray(cdReadOffset + 46 + nameLen, cdReadOffset + 46 + nameLen + cdExtraLen);
    const cdCommentBytes = bytes.subarray(
      cdReadOffset + 46 + nameLen + cdExtraLen,
      cdReadOffset + 46 + nameLen + cdExtraLen + cdCommentLen
    );
    const entryName = decoder.decode(nameBytes);

    cdReadOffset += 46 + nameLen + cdExtraLen + cdCommentLen;

    if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== LOC_SIGNATURE) {
      throw new Error(`Invalid PPTX archive: malformed local file header for ${entryName}`);
    }

    const locNameLen = view.getUint16(localHeaderOffset + 26, true);
    const locExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const locExtraBytes = bytes.subarray(
      localHeaderOffset + 30 + locNameLen,
      localHeaderOffset + 30 + locNameLen + locExtraLen
    );
    const dataStart = localHeaderOffset + 30 + locNameLen + locExtraLen;
    if (dataStart + origCompSize > bytes.byteLength) {
      throw new Error(`Invalid PPTX archive: truncated data for ${entryName}`);
    }
    const rawCompressed = bytes.subarray(dataStart, dataStart + origCompSize);

    // Clear bit 3 (data descriptor flag) because we write exact sizes & CRC in the local header
    const cleanFlags = origFlags & ~0x0008;
    let outMethod = origMethod;
    let outCrc = origCrc;
    let outCompSize = origCompSize;
    let outUncompSize = origUncompSize;
    let outPayload = rawCompressed;

    if (entryName === PRESENTATION_XML) {
      foundPresentationXml = true;
      let xmlBytes: Uint8Array;
      if (origMethod === 0) {
        xmlBytes = rawCompressed;
      } else if (origMethod === 8) {
        xmlBytes = inflateSync(rawCompressed);
      } else {
        throw new Error(`Unsupported ZIP compression method (${origMethod}) for ${PRESENTATION_XML}`);
      }

      const xmlText = decoder.decode(xmlBytes);
      const updatedXml = updatePresentationSlideSizeXml(xmlText, widthInches, heightInches);
      const updatedBytes = encoder.encode(updatedXml);

      outCrc = crc32(updatedBytes);
      outUncompSize = updatedBytes.byteLength;
      if (origMethod === 0) {
        outMethod = 0;
        outPayload = updatedBytes;
      } else {
        outMethod = 8;
        outPayload = deflateSync(updatedBytes, { level: 1 });
      }
      outCompSize = outPayload.byteLength;
    }

    // Write local file header
    const locHeader = new Uint8Array(30 + nameBytes.byteLength + locExtraBytes.byteLength);
    const locView = new DataView(locHeader.buffer);
    locView.setUint32(0, LOC_SIGNATURE, true);
    locView.setUint16(4, versionNeeded, true);
    locView.setUint16(6, cleanFlags, true);
    locView.setUint16(8, outMethod, true);
    locView.setUint16(10, modTime, true);
    locView.setUint16(12, modDate, true);
    locView.setUint32(14, outCrc, true);
    locView.setUint32(18, outCompSize, true);
    locView.setUint32(22, outUncompSize, true);
    locView.setUint16(26, nameBytes.byteLength, true);
    locView.setUint16(28, locExtraBytes.byteLength, true);
    locHeader.set(nameBytes, 30);
    locHeader.set(locExtraBytes, 30 + nameBytes.byteLength);

    const newLocalOffset = localWriteOffset;
    localChunks.push(locHeader, outPayload);
    localWriteOffset += locHeader.byteLength + outPayload.byteLength;

    // Write central directory header
    const cdHeader = new Uint8Array(
      46 + nameBytes.byteLength + cdExtraBytes.byteLength + cdCommentBytes.byteLength
    );
    const cdView = new DataView(cdHeader.buffer);
    cdView.setUint32(0, CEN_SIGNATURE, true);
    cdView.setUint16(4, versionMadeBy, true);
    cdView.setUint16(6, versionNeeded, true);
    cdView.setUint16(8, cleanFlags, true);
    cdView.setUint16(10, outMethod, true);
    cdView.setUint16(12, modTime, true);
    cdView.setUint16(14, modDate, true);
    cdView.setUint32(16, outCrc, true);
    cdView.setUint32(20, outCompSize, true);
    cdView.setUint32(24, outUncompSize, true);
    cdView.setUint16(28, nameBytes.byteLength, true);
    cdView.setUint16(30, cdExtraBytes.byteLength, true);
    cdView.setUint16(32, cdCommentBytes.byteLength, true);
    cdView.setUint16(34, diskStart, true);
    cdView.setUint16(36, internalAttrs, true);
    cdView.setUint32(38, externalAttrs, true);
    cdView.setUint32(42, newLocalOffset, true);
    cdHeader.set(nameBytes, 46);
    cdHeader.set(cdExtraBytes, 46 + nameBytes.byteLength);
    cdHeader.set(cdCommentBytes, 46 + nameBytes.byteLength + cdExtraBytes.byteLength);

    centralChunks.push(cdHeader);
  }

  if (!foundPresentationXml) {
    throw new Error("Invalid PPTX file: missing ppt/presentation.xml");
  }

  const centralDirOffset = localWriteOffset;
  let centralDirSize = 0;
  for (const ch of centralChunks) centralDirSize += ch.byteLength;

  const commentBytes = bytes.subarray(eocdOffset + 22, eocdOffset + 22 + commentLen);
  const newEocd = new Uint8Array(22 + commentBytes.byteLength);
  const eocdView = new DataView(newEocd.buffer);
  eocdView.setUint32(0, EOCD_SIGNATURE, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, entryCount, true);
  eocdView.setUint16(10, entryCount, true);
  eocdView.setUint32(12, centralDirSize, true);
  eocdView.setUint32(16, centralDirOffset, true);
  eocdView.setUint16(20, commentBytes.byteLength, true);
  newEocd.set(commentBytes, 22);

  return concatChunks([...localChunks, ...centralChunks, newEocd]);
}
