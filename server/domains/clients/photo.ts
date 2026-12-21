import sharp from "sharp";
import { checkOrigin, fail } from "../../lib/security";
import { getHeader, getRequestWebStream, type H3Event } from "h3";
import {
  recordDiagnostic,
  setDiagnosticInput,
  setDiagnosticOperation,
} from "../audit/diagnostics";
const photoLimit = 2 * 1024 * 1024;
export async function readPhotoUpload(event: H3Event) {
  setDiagnosticOperation(event, { area: "upload", name: "photo.upload" });
  checkOrigin(event);
  const contentType = getHeader(event, "content-type")?.split(";")[0] || "";
  if (!["image/png", "image/jpeg", "image/webp"].includes(contentType))
    fail(415, "Usa un’immagine PNG, JPEG o WebP.");
  const headerLength = Number(getHeader(event, "content-length") || 0);
  if (headerLength > photoLimit)
    fail(413, "L’immagine supera il limite di 2 MB.");
  const reader = getRequestWebStream(event)?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader)
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > photoLimit) {
        await reader.cancel();
        fail(413, "L’immagine supera il limite di 2 MB.");
      }
      chunks.push(chunk.value);
    }
  return normalizePhoto(event, contentType, Buffer.concat(chunks));
}

export async function normalizePhoto(
  event: H3Event,
  contentType: string,
  bytes: Buffer,
) {
  const size = bytes.length;
  if (size > photoLimit) fail(413, "L’immagine supera il limite di 2 MB.");
  if (!["image/png", "image/jpeg", "image/webp"].includes(contentType))
    fail(415, "Usa un’immagine PNG, JPEG o WebP.");
  setDiagnosticInput(
    event,
    { kind: "image", mimeType: contentType, sizeBytes: size },
    [{ field: "imageBinary", reason: "binary-or-archive" }],
  );
  try {
    const image = sharp(bytes, {
      limitInputPixels: 16_000_000,
      failOn: "warning",
    });
    const meta = await image.metadata();
    if (
      !["png", "jpeg", "webp"].includes(meta.format || "") ||
      (meta.pages || 1) !== 1 ||
      !meta.width ||
      !meta.height ||
      meta.width > 8192 ||
      meta.height > 8192
    )
      throw new Error("invalid image");
    return await image
      .rotate()
      .resize(512, 512, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
  } catch (error) {
    if (!(error instanceof Error && error.message === "invalid image")) {
      recordDiagnostic({
        source: "server",
        kind: "handled",
        event: "photo-processing-failed",
        operation: { area: "upload", name: "photo.upload", step: "sharp" },
        error,
      });
    }
    fail(
      400,
      "Immagine non valida. Usa PNG, JPEG o WebP statici, fino a 16 megapixel.",
    );
  }
}
