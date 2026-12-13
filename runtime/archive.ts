// Read Git tar snapshots without extracting files or following links.
// Unsupported entry types are rejected rather than interpreted as filesystem operations.
export function archiveFiles(archive: Buffer): Map<string, string> {
  if (archive.length > 32 * 1024 * 1024 || archive.length % 512 !== 0)
    throw new Error("archive-limit");
  const files = new Map<string, string>();
  const seenPaths = new Set<string>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let nextPath: string | undefined;
  let entries = 0;
  const field = (buffer: Buffer) =>
    decoder.decode(
      buffer.subarray(
        0,
        buffer.indexOf(0) < 0 ? buffer.length : buffer.indexOf(0),
      ),
    );
  function safePath(path: string) {
    if (
      !path ||
      path.startsWith("/") ||
      path.includes("\\") ||
      /[\x00-\x1f\x7f]/.test(path) ||
      path.split("/").some((part) => part === ".." || part === ".")
    )
      throw new Error("archive-path");
    return path;
  }
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      if (archive.subarray(offset).some((byte) => byte !== 0))
        throw new Error("archive-trailer");
      break;
    }
    if (++entries > 10000) throw new Error("archive-entries");
    const octal = (data: Buffer) => {
      const value = field(data).trim();
      if (!/^[0-7]+$/.test(value)) throw new Error("archive-number");
      return parseInt(value, 8);
    };
    const checksum = header.reduce(
      (sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte),
      0,
    );
    if (checksum !== octal(header.subarray(148, 156)))
      throw new Error("archive-checksum");
    const size = octal(header.subarray(124, 136));
    const end = offset + 512 + size;
    if (!Number.isSafeInteger(end) || end > archive.length)
      throw new Error("archive-size");
    const content = archive.subarray(offset + 512, end);
    const type = String.fromCharCode(header[156]);
    const prefix = field(header.subarray(345, 500));
    const name = field(header.subarray(0, 100));
    const path = safePath(nextPath ?? (prefix ? `${prefix}/${name}` : name));
    nextPath = undefined;
    if (type === "g" || type === "x") {
      // Git uses global PAX metadata for the commit; per-file PAX can carry long paths.
      for (let cursor = 0; cursor < content.length;) {
        const space = content.indexOf(32, cursor);
        if (space < 0) throw new Error("archive-pax");
        const lengthText = content.subarray(cursor, space).toString("ascii");
        if (!/^[1-9][0-9]*$/.test(lengthText)) throw new Error("archive-pax");
        const length = Number(lengthText);
        if (
          length <= space - cursor + 2 ||
          cursor + length > content.length ||
          content[cursor + length - 1] !== 10
        )
          throw new Error("archive-pax");
        const record = decoder.decode(
          content.subarray(space + 1, cursor + length - 1),
        );
        const equal = record.indexOf("=");
        const key = record.slice(0, equal);
        if (key === "path" && type === "x")
          nextPath = safePath(record.slice(equal + 1));
        else if (!["comment", "mtime", "atime", "ctime"].includes(key))
          throw new Error("archive-pax-key");
        cursor += length;
      }
    } else if (type === "0" || type === "\0") {
      if (seenPaths.has(path)) throw new Error("archive-duplicate");
      seenPaths.add(path);
      // Binary and large files are not offered as text to the model.
      if (size <= 1024 * 1024 && !content.includes(0)) {
        try {
          files.set(path, decoder.decode(content));
        } catch {
          /* Non-UTF8 data is not source text. */
        }
      }
    } else if (type !== "5") throw new Error("archive-entry-type");
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (nextPath) throw new Error("archive-pax");
  return files;
}
