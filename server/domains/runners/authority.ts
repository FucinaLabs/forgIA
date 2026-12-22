import { execFile } from "node:child_process";
import {
  createPublicKey,
  randomBytes,
  generateKeyPairSync,
  X509Certificate,
} from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { isIP } from "node:net";

export class ProtocolError extends Error {
  readonly status: number;
  constructor(status = 403) {
    super("Request refused");
    this.status = status;
  }
}
export function normalizeKey(pem: string) {
  try {
    if (!pem.startsWith("-----BEGIN PUBLIC KEY-----"))
      throw new ProtocolError(400);
    const key = createPublicKey(pem);
    if (key.asymmetricKeyDetails?.namedCurve === "prime256v1")
      return key.export({ type: "spki", format: "pem" }).toString();
  } catch {
    /* Invalid public material. */
  }
  throw new ProtocolError(400);
}

const openssl = promisify(execFile);
const run = (args: string[]) =>
  openssl("openssl", args, { timeout: 5000, maxBuffer: 16384 });
async function initialize(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const ca = join(dir, "authority");
  try {
    await readFile(join(ca, "ca.pem"));
    return ca;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const tmp = await mkdtemp(join(dir, ".issuer-"));
  try {
    await run([
      "req",
      "-new",
      "-x509",
      "-sha256",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-noenc",
      "-days",
      "3650",
      "-subj",
      "/CN=ForgIA Runner CA",
      "-addext",
      "basicConstraints=critical,CA:TRUE,pathlen:0",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign",
      "-keyout",
      join(tmp, "ca.key"),
      "-out",
      join(tmp, "ca.pem"),
    ]);
    await rename(tmp, ca).catch(async (error) => {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      await readFile(join(ca, "ca.pem"));
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  return ca;
}
export async function authority(dir: string, host: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,251}$/.test(host))
    throw Error("Invalid runner endpoint");
  const ca = await initialize(dir);
  async function issue(subject: string, publicKey: string, server = false) {
    const temp = await mkdtemp(join(dir, ".issue-"));
    try {
      const extensions = [
        "basicConstraints=critical,CA:FALSE",
        "keyUsage=critical,digitalSignature",
        "extendedKeyUsage=" + (server ? "serverAuth" : "clientAuth"),
      ];
      if (server)
        extensions.push(
          "subjectAltName=" + (isIP(host) ? "IP:" : "DNS:") + host,
        );
      const pub = join(temp, "public.pem"),
        ext = join(temp, "extensions");
      await writeFile(pub, normalizeKey(publicKey));
      await writeFile(ext, extensions.join("\n") + "\n");
      const { stdout } = await run([
        "x509",
        "-new",
        "-sha256",
        "-subj",
        "/CN=" + subject,
        "-force_pubkey",
        pub,
        "-extfile",
        ext,
        "-days",
        server ? "365" : "7",
        "-set_serial",
        "0x" + randomBytes(18).toString("hex"),
        "-CA",
        join(ca, "ca.pem"),
        "-CAkey",
        join(ca, "ca.key"),
      ]);
      return stdout;
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  const pair = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return {
    ca: await readFile(join(ca, "ca.pem"), "utf8"),
    key: pair.privateKey,
    cert: await issue("ForgIA", pair.publicKey, true),
    async client(id: string, key: string) {
      const cert = await issue(id, key);
      const x = new X509Certificate(cert);
      return {
        cert,
        fingerprint: x.fingerprint256,
        expires: new Date(x.validTo),
      };
    },
  };
}
export type Authority = Awaited<ReturnType<typeof authority>>;
