#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startStaticAppServer } from "../app/tools/serve-app.mjs";
import { editionRoot, parseDesktopJson, readEdition } from "./desktop-edition.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));

export function startPairedReader({ port = 0 } = {}) {
  const root = editionRoot(repo, resolve(repo, "..", "Berean"));
  const notices = ["LICENSE", "NOTICE.md"].map(path => {
    const bytes = readFileSync(resolve(repo, path));
    return { path, logicalBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  const files = new Map(readEdition(root, notices).map(entry => ["/" + entry.path, entry.bytes]));
  const manifest = parseDesktopJson(files.get("/data/manifest.json"));
  if (manifest.books?.length !== 66 || manifest.interlinear_format !== "berean-v1"
    || manifest.dictionary_format !== "strongs-berean-v1" || manifest.comparison?.join(",") !== "bsb,kjv") {
    throw new Error("Expected a complete BSB and KJV edition with Strong’s dictionaries.");
  }
  return startStaticAppServer({ port, editionFiles: files });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const option = process.argv.indexOf("--port");
  const port = option < 0 ? 47232 : Number(process.argv[option + 1]);
  try {
    const { server, url } = await startPairedReader({ port });
    console.log("Bible Language Study is available at " + url + "/");
    console.log("Press Ctrl+C here to stop serving the local reader.");
    const close = () => server.close(() => process.exit(0));
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
    if (process.argv.includes("--open") && process.platform === "win32") {
      spawn("explorer.exe", [url + "/"], { stdio: "ignore", windowsHide: true }).unref();
    }
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    console.error("Port " + port + " is in use. Pass --port 0 to choose a free port.");
    process.exitCode = 1;
  }
}
