// Copied only into the instrumented runtime. Both ends derive the order and
// size of the frame from the same trusted Istanbul baseline. The sandbox
// cannot supply paths, object keys, lengths or arbitrary log contents.
import { spawn as launch } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync, writeSync } from "node:fs";

export function stepChannel(layout) {
  function visit(sample, transfer) {
    for (const [file, shape] of Object.entries(layout)) {
      const counts = sample[file];
      for (const kind of ["s", "f", "b"]) {
        for (const key of Object.keys(shape[kind])) {
          if (kind === "b") {
            for (const arm of Object.keys(shape.b[key]))
              transfer(counts?.b[key], arm);
          } else transfer(counts?.[kind], key);
        }
      }
    }
  }
  let size = 0;
  visit({}, () => size++);
  function encode(sample) {
    const frame = Buffer.alloc(size);
    let offset = 0;
    visit(sample, (group, key) => {
      frame[offset++] = Number(group?.[key] > 0);
    });
    return frame;
  }
  function decode(frame) {
    if (frame.length !== size || frame.some((hit) => hit > 1)) return;
    const counts = structuredClone(layout);
    let offset = 0;
    visit(counts, (group, key) => {
      group[key] = frame[offset++];
    });
    return counts;
  }
  function spawn(command, args, options) {
    const agent = launch(command, args, {
      ...options,
      stdio: [...options.stdio, "pipe"],
    });
    const pipe = agent.stdio[3];
    const frame = Buffer.alloc(size);
    let length = 0;
    pipe.on("data", (chunk) => {
      if (length + chunk.length <= size) chunk.copy(frame, length);
      length += chunk.length;
    });
    // Killing the namespace can interrupt a frame. Never publish partial data.
    pipe.on("error", () => {
      length = Infinity;
    });
    pipe.on("end", () => {
      if (length !== size) return;
      const snapshot = decode(frame);
      if (snapshot)
        writeFileSync(
          "/tmp/forgia-coverage-" + randomUUID() + ".json",
          JSON.stringify(snapshot),
          { mode: 0o600, flag: "wx" },
        );
    });
    return agent;
  }
  function collectStep() {
    process.on("exit", () => {
      const frame = encode(globalThis.__coverage__);
      for (let offset = 0; offset < size;)
        offset += writeSync(3, frame, offset, size - offset);
    });
  }
  return { spawn, collectStep, encode, decode };
}
