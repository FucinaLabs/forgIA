import sharp from "sharp";
import { checkOrigin, fail } from "../../lib/security";
import { getHeader, getRequestWebStream, type H3Event } from "h3";
const photoLimit = 2 * 1024 * 1024;
export async function readPhotoUpload(event: H3Event) {
  checkOrigin(event);
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(
      getHeader(event, "content-type")?.split(";")[0] || "",
    )
  )
    fail(415, "Usa un’immagine PNG, JPEG o WebP.");
  if (Number(getHeader(event, "content-length")) > photoLimit)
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
  try {
    const image = sharp(Buffer.concat(chunks), {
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
  } catch {
    fail(
      400,
      "Immagine non valida. Usa PNG, JPEG o WebP statici, fino a 16 megapixel.",
    );
  }
}
