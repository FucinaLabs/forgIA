import {
  chmodSync,
  chownSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
const token = process.env.FORGIA_PI_TOKEN || "";
if (!/^[a-fA-F0-9]{32,}$/.test(token))
  throw new Error(
    "FORGIA_PI_TOKEN must contain at least 32 hexadecimal characters.",
  );
const path = "/run/secrets/pi-runtime-token";
try {
  writeFileSync(path, token, { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  if (readFileSync(path, "utf8") !== token)
    throw new Error(
      "Pi token differs from the initialized volume; restore the configured token before starting.",
    );
}
const info = statSync(path);
if ((info.mode & 0o777) !== 0o600) chmodSync(path, 0o600);
if (info.uid !== 1000 || info.gid !== 1000) chownSync(path, 1000, 1000);
