import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveFiles } from "../archive.ts";

function tar(path: string, value: string, type = "0") {
  const content = Buffer.from(value);
  const header = Buffer.alloc(512);
  header.write(path, 0, 100, "utf8");
  header.write(content.length.toString(8).padStart(11, "0") + "\0", 124);
  header.write("        ", 148);
  header.write(type, 156);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([
    header,
    content,
    Buffer.alloc((512 - (content.length % 512)) % 512),
    Buffer.alloc(1024),
  ]);
}
test("Git source text can be read without extraction", () => {
  const archive = tar("src/payment.ts", "export const methods = ['card'];\n");
  assert.equal(
    archiveFiles(archive).get("src/payment.ts"),
    "export const methods = ['card'];\n",
  );
});
test("Traversal, absolute paths and links cannot reach host files", () => {
  for (const path of [
    "../outside",
    "/etc/passwd",
    "src/../../outside",
    "src\\outside",
  ])
    assert.throws(() => archiveFiles(tar(path, "fixture")), /archive-path/);
  for (const type of ["1", "2", "3", "6", "L"])
    assert.throws(
      () => archiveFiles(tar("source", "fixture", type)),
      /archive-entry-type/,
    );
});
test("Corruption and inconsistent lengths are rejected", () => {
  const bad = tar("src/main.ts", "fixture");
  bad[1] ^= 1;
  assert.throws(() => archiveFiles(bad), /archive-checksum/);
  assert.throws(() => archiveFiles(Buffer.alloc(513)), /archive-limit/);
  const trailer = tar("src/main.ts", "fixture");
  trailer[trailer.length - 1] = 1;
  assert.throws(() => archiveFiles(trailer), /archive-trailer/);
});
test("Binary files are not offered to the model as text", () => {
  assert.equal(archiveFiles(tar("binary.dat", "\0binary")).size, 0);
});

test("PAX paths are validated and applied to the following file", () => {
  const withPath = (path: string) => {
    const body = `path=${path}\n`;
    let length = Buffer.byteLength(body) + 2;
    while (length !== Buffer.byteLength(`${length} ${body}`))
      length = Buffer.byteLength(`${length} ${body}`);
    return Buffer.concat([
      tar("pax", `${length} ${body}`, "x").subarray(0, -1024),
      tar("placeholder", "fixture"),
    ]);
  };
  const path = "src/" + "long-name-".repeat(15) + ".ts";
  assert.equal(archiveFiles(withPath(path)).get(path), "fixture");
  assert.throws(() => archiveFiles(withPath("../escape")), /archive-path/);
});

test("Duplicate paths cannot silently replace earlier binary entries", () => {
  assert.throws(
    () =>
      archiveFiles(
        Buffer.concat([
          tar("source", "\0binary").subarray(0, -1024),
          tar("source", "replacement"),
        ]),
      ),
    /archive-duplicate/,
  );
});
