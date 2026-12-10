export type ImageFormat = 'JPEG' | 'PNG' | 'WEBP' | 'UNKNOWN';

export interface MetadataItem {
  id: string;
  category:
    | 'EXIF'
    | 'XMP'
    | 'IPTC'
    | 'C2PA'
    | 'PNG_TEXT'
    | 'COMMENT'
    | 'ICC'
    | 'HEADER';
  label: string;
  bytes: number;
  summary: string;
  details: string[];
  isSensitive: boolean;
}

export interface MetadataReport {
  format: ImageFormat;
  fileSize: number;
  items: MetadataItem[];
  sensitiveCount: number;
  totalMetadataBytes: number;
}

const textDecoder = new TextDecoder('utf-8', { fatal: false });
const latin1Decoder = new TextDecoder('latin1');

function readAscii(view: DataView, start: number, len: number): string {
  const end = Math.min(view.byteLength, start + len);
  if (end <= start) return '';
  return latin1Decoder.decode(new Uint8Array(view.buffer, view.byteOffset + start, end - start));
}

function readUtf8(view: DataView, start: number, len: number): string {
  const end = Math.min(view.byteLength, start + len);
  if (end <= start) return '';
  return textDecoder.decode(new Uint8Array(view.buffer, view.byteOffset + start, end - start));
}

function sanitizePrintable(str: string, maxLen = 180): string {
  const cleaned = str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen) + '…';
}

const EXIF_TAGS: Record<number, string> = {
  0x010e: 'ImageDescription',
  0x010f: 'Make',
  0x0110: 'Model',
  0x0112: 'Orientation',
  0x0131: 'Software',
  0x0132: 'DateTime',
  0x013b: 'Artist',
  0x8298: 'Copyright',
  0x8769: 'ExifIFD',
  0x8825: 'GPSInfoIFD',
};

function parseExifTags(bytes: Uint8Array): string[] {
  if (bytes.length < 14) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let tiffStart = 0;
  if (readAscii(view, 0, 6) === 'Exif\0\0') {
    tiffStart = 6;
  }
  if (tiffStart + 8 > view.byteLength) return [];

  const endian = readAscii(view, tiffStart, 2);
  if (endian !== 'II' && endian !== 'MM') return [];
  const le = endian === 'II';

  const magic = view.getUint16(tiffStart + 2, le);
  if (magic !== 42) return [];

  const ifd0Rel = view.getUint32(tiffStart + 4, le);
  const ifd0 = tiffStart + ifd0Rel;
  if (ifd0 + 2 > view.byteLength) return [];

  const count = Math.min(view.getUint16(ifd0, le), 64);
  const details: string[] = [];

  for (let i = 0; i < count; i++) {
    const entry = ifd0 + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = view.getUint16(entry, le);
    const type = view.getUint16(entry + 2, le);
    const valCount = view.getUint32(entry + 4, le);
    const tagName = EXIF_TAGS[tag];
    if (!tagName) continue;

    if (tag === 0x8825) {
      details.push('GPSInfoIFD: Có dữ liệu tọa độ GPS');
      continue;
    }
    if (tag === 0x8769) {
      details.push('ExifIFD: Có bảng thông số máy ảnh / thời gian chụp');
      continue;
    }

    if (type === 2 && valCount > 0) {
      // ASCII string
      let strOffset = entry + 8;
      if (valCount > 4) {
        strOffset = tiffStart + view.getUint32(entry + 8, le);
      }
      if (strOffset + valCount <= view.byteLength) {
        const val = sanitizePrintable(readUtf8(view, strOffset, valCount), 90);
        if (val) details.push(`${tagName}: ${val}`);
      }
    } else if ((type === 3 || type === 4) && valCount === 1) {
      const num =
        type === 3 ? view.getUint16(entry + 8, le) : view.getUint32(entry + 8, le);
      details.push(`${tagName}: ${num}`);
    }
  }

  return details;
}

function parseXmpHighlights(xml: string): string[] {
  const details: string[] = [];
  const patterns: Array<[string, RegExp]> = [
    ['DigitalSourceType', /DigitalSourceType[^>]*>([^<]+)<|DigitalSourceType="([^"]+)"/i],
    ['CreatorTool', /CreatorTool[^>]*>([^<]+)<|CreatorTool="([^"]+)"/i],
    ['Credit', /credit[^>]*>([^<]+)<|credit="([^"]+)"/i],
    ['CreateDate', /CreateDate[^>]*>([^<]+)<|CreateDate="([^"]+)"/i],
    ['Description', /dc:description[\s\S]*?<rdf:li[^>]*>([^<]+)</i],
  ];

  for (const [label, rx] of patterns) {
    const m = xml.match(rx);
    if (m) {
      const val = sanitizePrintable(m[1] || m[2] || '', 120);
      if (val) details.push(`${label}: ${val}`);
    }
  }

  const aiHits: string[] = [];
  for (const kw of ['Google', 'Gemini', 'Flow', 'Imagen', 'Veo', 'trainedAlgorithmicMedia', 'c2pa']) {
    if (xml.toLowerCase().includes(kw.toLowerCase())) {
      aiHits.push(kw);
    }
  }
  if (aiHits.length > 0) {
    details.push(`Từ khóa AI phát hiện: ${aiHits.join(', ')}`);
  }

  if (details.length === 0) {
    const clean = sanitizePrintable(xml.replace(/<[^>]+>/g, ' '), 140);
    if (clean) details.push(clean);
  }
  return details;
}

function parseIccDescription(bytes: Uint8Array): string {
  // Look for 'desc' tag or readable ASCII inside ICC header/tags
  const ascii = latin1Decoder.decode(bytes);
  for (const known of ['sRGB', 'Display P3', 'Adobe RGB', 'ProPhoto']) {
    if (ascii.includes(known)) return known;
  }
  return `ICC Color Profile (${bytes.length} bytes)`;
}

function inspectJpeg(view: DataView): MetadataItem[] {
  const items: MetadataItem[] = [];
  let offset = 2; // skip FF D8
  let idx = 0;

  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    // skip fill FF bytes
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) {
      offset++;
    }
    if (offset >= view.byteLength) break;
    const marker = view.getUint8(offset);
    offset++;

    // SOS (Start of Scan) or EOI: stop scanning headers
    if (marker === 0xda || marker === 0xd9) break;
    // Standalone markers
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }

    if (offset + 2 > view.byteLength) break;
    const segLen = view.getUint16(offset, false);
    if (segLen < 2 || offset + segLen > view.byteLength) break;

    const payloadStart = offset + 2;
    const payloadLen = segLen - 2;
    const payloadBytes = new Uint8Array(view.buffer, view.byteOffset + payloadStart, payloadLen);
    const sig = readAscii(view, payloadStart, Math.min(36, payloadLen));
    idx++;

    if (marker === 0xe0 && sig.startsWith('JFIF')) {
      items.push({
        id: `jpg-app0-${idx}`,
        category: 'HEADER',
        label: 'APP0 (JFIF Header)',
        bytes: segLen + 2,
        summary: 'Thông số định dạng JPEG cơ bản (không chứa dữ liệu nhạy cảm)',
        details: [],
        isSensitive: false,
      });
    } else if (marker === 0xe1 && sig.startsWith('Exif\0\0')) {
      const details = parseExifTags(payloadBytes);
      items.push({
        id: `jpg-exif-${idx}`,
        category: 'EXIF',
        label: 'APP1 (EXIF Metadata)',
        bytes: segLen + 2,
        summary: details.length > 0 ? details[0] : 'Dữ liệu EXIF (máy ảnh / phần mềm / thời gian)',
        details,
        isSensitive: true,
      });
    } else if (marker === 0xe1 && sig.startsWith('http://ns.adobe.com/xap/1.0/')) {
      const xml = readUtf8(view, payloadStart + 29, Math.max(0, payloadLen - 29));
      const details = parseXmpHighlights(xml);
      items.push({
        id: `jpg-xmp-${idx}`,
        category: 'XMP',
        label: 'APP1 (XMP / AI Provenance)',
        bytes: segLen + 2,
        summary: details[0] || 'Gói XML XMP gắn thông tin nguồn gốc ảnh',
        details,
        isSensitive: true,
      });
    } else if (marker === 0xe2 && sig.startsWith('ICC_PROFILE')) {
      const desc = parseIccDescription(payloadBytes);
      items.push({
        id: `jpg-icc-${idx}`,
        category: 'ICC',
        label: 'APP2 (ICC Color Profile)',
        bytes: segLen + 2,
        summary: desc,
        details: [],
        isSensitive: false,
      });
    } else if (
      marker === 0xeb ||
      sig.toLowerCase().includes('jumb') ||
      sig.toLowerCase().includes('c2pa')
    ) {
      items.push({
        id: `jpg-c2pa-${idx}`,
        category: 'C2PA',
        label: `APP${marker - 0xe0} (C2PA / JUMBF Content Credentials)`,
        bytes: segLen + 2,
        summary: 'Chứng thực nguồn gốc số C2PA / Content Credentials',
        details: [sanitizePrintable(readUtf8(view, payloadStart, Math.min(256, payloadLen)), 160)],
        isSensitive: true,
      });
    } else if (marker === 0xed || sig.startsWith('Photoshop 3.0')) {
      items.push({
        id: `jpg-iptc-${idx}`,
        category: 'IPTC',
        label: 'APP13 (IPTC / Photoshop)',
        bytes: segLen + 2,
        summary: 'Dữ liệu IPTC / bản quyền / tác giả',
        details: [],
        isSensitive: true,
      });
    } else if (marker === 0xfe) {
      const text = sanitizePrintable(readUtf8(view, payloadStart, payloadLen), 160);
      items.push({
        id: `jpg-com-${idx}`,
        category: 'COMMENT',
        label: 'COM (JPEG Comment)',
        bytes: segLen + 2,
        summary: text || 'Ghi chú nhúng trong file JPEG',
        details: text ? [text] : [],
        isSensitive: true,
      });
    } else if (marker >= 0xe1 && marker <= 0xef) {
      items.push({
        id: `jpg-app-${idx}`,
        category: 'EXIF',
        label: `APP${marker - 0xe0} (Metadata Segment)`,
        bytes: segLen + 2,
        summary: sanitizePrintable(sig, 80) || `Segment APP${marker - 0xe0}`,
        details: [],
        isSensitive: true,
      });
    }

    offset += segLen;
  }

  return items;
}

function inspectPng(view: DataView): MetadataItem[] {
  const items: MetadataItem[] = [];
  let offset = 8; // skip 8-byte PNG signature
  let idx = 0;

  while (offset + 12 <= view.byteLength) {
    const length = view.getUint32(offset, false);
    const type = readAscii(view, offset + 4, 4);
    const dataStart = offset + 8;
    if (dataStart + length + 4 > view.byteLength) break;
    const payload = new Uint8Array(view.buffer, view.byteOffset + dataStart, length);
    idx++;

    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      const raw = readUtf8(view, dataStart, Math.min(length, 2048));
      const nullPos = raw.indexOf('\0');
      const key = nullPos >= 0 ? raw.slice(0, nullPos) : type;
      const val =
        type === 'zTXt'
          ? '(Dữ liệu nén zlib)'
          : sanitizePrintable(nullPos >= 0 ? raw.slice(nullPos + 1) : raw, 150);
      const isXmp = key.toLowerCase().includes('xmp');
      items.push({
        id: `png-text-${idx}`,
        category: isXmp ? 'XMP' : 'PNG_TEXT',
        label: `PNG ${type}: ${key || 'Text'}`,
        bytes: length + 12,
        summary: val || `Chunk ${type}`,
        details: isXmp ? parseXmpHighlights(raw) : val ? [`${key}: ${val}`] : [],
        isSensitive: true,
      });
    } else if (type === 'eXIf') {
      const details = parseExifTags(payload);
      items.push({
        id: `png-exif-${idx}`,
        category: 'EXIF',
        label: 'PNG eXIf Chunk',
        bytes: length + 12,
        summary: details[0] || 'Dữ liệu EXIF nhúng trong PNG',
        details,
        isSensitive: true,
      });
    } else if (type === 'tIME') {
      let dateStr = 'Dấu thời gian chỉnh sửa file';
      if (length === 7) {
        const yr = view.getUint16(dataStart, false);
        const mo = view.getUint8(dataStart + 2);
        const da = view.getUint8(dataStart + 3);
        const hr = view.getUint8(dataStart + 4);
        const mn = view.getUint8(dataStart + 5);
        const sc = view.getUint8(dataStart + 6);
        dateStr = `${yr}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')} ${String(hr).padStart(2, '0')}:${String(mn).padStart(2, '0')}:${String(sc).padStart(2, '0')} UTC`;
      }
      items.push({
        id: `png-time-${idx}`,
        category: 'EXIF',
        label: 'PNG tIME (Timestamp)',
        bytes: length + 12,
        summary: dateStr,
        details: [dateStr],
        isSensitive: true,
      });
    } else if (type === 'caBX') {
      items.push({
        id: `png-c2pa-${idx}`,
        category: 'C2PA',
        label: 'PNG caBX (C2PA Content Credentials)',
        bytes: length + 12,
        summary: 'Chứng thực nguồn gốc số C2PA',
        details: [],
        isSensitive: true,
      });
    } else if (type === 'iCCP') {
      items.push({
        id: `png-icc-${idx}`,
        category: 'ICC',
        label: 'PNG iCCP (ICC Color Profile)',
        bytes: length + 12,
        summary: 'Hồ sơ màu ICC',
        details: [],
        isSensitive: false,
      });
    } else if (type === 'pHYs') {
      items.push({
        id: `png-phys-${idx}`,
        category: 'HEADER',
        label: 'PNG pHYs (Pixel Density)',
        bytes: length + 12,
        summary: 'Thông số mật độ điểm ảnh DPI (không nhạy cảm)',
        details: [],
        isSensitive: false,
      });
    }

    if (type === 'IEND') break;
    offset = dataStart + length + 4;
  }

  return items;
}

function inspectWebp(view: DataView): MetadataItem[] {
  const items: MetadataItem[] = [];
  let offset = 12; // skip RIFF + size + WEBP
  let idx = 0;

  while (offset + 8 <= view.byteLength) {
    const fourCC = readAscii(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (dataStart + size > view.byteLength) break;
    const payload = new Uint8Array(view.buffer, view.byteOffset + dataStart, size);
    idx++;

    if (fourCC === 'EXIF') {
      const details = parseExifTags(payload);
      items.push({
        id: `webp-exif-${idx}`,
        category: 'EXIF',
        label: 'WebP EXIF Chunk',
        bytes: size + 8,
        summary: details[0] || 'Dữ liệu EXIF nhúng trong WebP',
        details,
        isSensitive: true,
      });
    } else if (fourCC === 'XMP ') {
      const xml = readUtf8(view, dataStart, size);
      const details = parseXmpHighlights(xml);
      items.push({
        id: `webp-xmp-${idx}`,
        category: 'XMP',
        label: 'WebP XMP Chunk',
        bytes: size + 8,
        summary: details[0] || 'Gói XML XMP gắn thông tin nguồn gốc',
        details,
        isSensitive: true,
      });
    } else if (fourCC === 'ICCP') {
      items.push({
        id: `webp-icc-${idx}`,
        category: 'ICC',
        label: 'WebP ICCP (Color Profile)',
        bytes: size + 8,
        summary: parseIccDescription(payload),
        details: [],
        isSensitive: false,
      });
    }

    // RIFF chunks are padded to even byte boundaries
    offset = dataStart + size + (size & 1);
  }

  return items;
}

/**
 * Inspects binary JPEG, PNG, or WebP buffers for embedded metadata segments
 * (EXIF, XMP, IPTC, C2PA/JUMBF, PNG text chunks, comments, ICC, headers).
 */
export function inspectMetadata(buffer: ArrayBuffer): MetadataReport {
  const view = new DataView(buffer);
  let format: ImageFormat = 'UNKNOWN';
  let items: MetadataItem[] = [];

  if (view.byteLength >= 4 && view.getUint8(0) === 0xff && view.getUint8(1) === 0xd8) {
    format = 'JPEG';
    items = inspectJpeg(view);
  } else if (
    view.byteLength >= 8 &&
    view.getUint32(0, false) === 0x89504e47 &&
    view.getUint32(4, false) === 0x0d0a1a0a
  ) {
    format = 'PNG';
    items = inspectPng(view);
  } else if (
    view.byteLength >= 12 &&
    readAscii(view, 0, 4) === 'RIFF' &&
    readAscii(view, 8, 4) === 'WEBP'
  ) {
    format = 'WEBP';
    items = inspectWebp(view);
  }

  const sensitiveCount = items.filter((item) => item.isSensitive).length;
  const totalMetadataBytes = items.reduce((acc, item) => acc + item.bytes, 0);

  return {
    format,
    fileSize: buffer.byteLength,
    items,
    sensitiveCount,
    totalMetadataBytes,
  };
}
