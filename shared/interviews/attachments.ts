export const INTERVIEW_ATTACHMENT_LIMITS = {
  maxCount: 10,
  maxImages: 5,
  maxImageBytes: 4 * 1024 * 1024,
  maxTotalImageBytes: 10 * 1024 * 1024,
  maxTextBytes: 256 * 1024,
  maxLinkResponseBytes: 256 * 1024,
  maxLinkChars: 16000,
} as const;

const TEXT_EXTENSIONS: Record<string, string> = {
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
};

export function detectImageMime(
  buffer: Uint8Array,
): "image/png" | "image/jpeg" | "image/webp" | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  )
    return "image/png";
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  )
    return "image/jpeg";
  if (
    buffer.length >= 12 &&
    new TextDecoder().decode(buffer.subarray(0, 4)) === "RIFF" &&
    new TextDecoder().decode(buffer.subarray(8, 12)) === "WEBP"
  )
    return "image/webp";
  return null;
}

export function validateTextAttachment(
  buffer: Uint8Array,
  filename: string,
): { mimeType: string; text: string } | null {
  if (
    !buffer.length ||
    buffer.length > INTERVIEW_ATTACHMENT_LIMITS.maxTextBytes
  )
    return null;
  const dot = filename.lastIndexOf(".");
  const ext = dot >= 0 ? filename.slice(dot).toLowerCase() : "";
  const mimeType = TEXT_EXTENSIONS[ext];
  if (!mimeType) return null;
  if (buffer.includes(0)) return null;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const text = decoder.decode(buffer);
    if (!text.trim()) return null;
    return { mimeType, text };
  } catch {
    return null;
  }
}

export function validateAttachmentSelection(
  data: Uint8Array,
  filename: string,
  existing: { kind: string; sizeBytes: number }[],
  supportsImages: boolean,
): string | null {
  if (existing.length >= INTERVIEW_ATTACHMENT_LIMITS.maxCount)
    return "Hai raggiunto il limite massimo di allegati per questa intervista.";
  if (detectImageMime(data)) {
    if (!supportsImages) return "Il modello selezionato non supporta immagini.";
    if (data.length > INTERVIEW_ATTACHMENT_LIMITS.maxImageBytes)
      return "L’immagine supera il limite massimo consentito.";
    const images = existing.filter((item) => item.kind === "image");
    if (images.length >= INTERVIEW_ATTACHMENT_LIMITS.maxImages)
      return "Hai raggiunto il limite massimo di immagini per questa intervista.";
    if (
      images.reduce((sum, item) => sum + item.sizeBytes, 0) + data.length >
      INTERVIEW_ATTACHMENT_LIMITS.maxTotalImageBytes
    )
      return "Le immagini allegate superano il limite complessivo dell’intervista.";
  } else if (!validateTextAttachment(data, filename))
    return "Formato o dimensione non valida: carica immagini PNG/JPEG/WebP o file testuali (.txt, .log, .md, .json, .csv, .xml, .yaml) fino a 256 KiB.";
  return null;
}
