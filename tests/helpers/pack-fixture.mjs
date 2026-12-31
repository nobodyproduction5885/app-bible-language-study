import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { PhysicalPackManager } from "../../app/src/physical-pack-manager.js";
import { MemoryPhysicalPackRegistry } from "../../app/src/physical-pack-registry.js";
import { canonicalAggregateFrame } from "../../app/src/physical-pack-contract.js";
import { createWebDigestService, createCacheStoragePhysicalByteStore } from "../../app/src/platform/physical-services.js";

const hash = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const baseUrl = "https://fixture.invalid/";
const packageIdentity = { schema_version: 1, package_id: "test-package", content_sha256: hash("package") };
const compatibility = { minimum_app_version: "1.0.0", maximum_app_version_exclusive: "2.0.0" };
const provenance = { license_note: "Synthetic test fixture", notice_path: "NOTICE.md", source_manifest_path: "source.json", source_refs: ["synthetic"] };

function fixture(version) {
  const body = json({ version });
  const files = [{ path: "data/search/manifest.json", bytes: Buffer.byteLength(body), media_type: "application/json", sha256: hash(body) }];
  const manifest = {
    kind: "bibleapp:physical-pack-manifest", schema_version: 1,
    pack_id: "search-verses", pack_version: version, label: "Search fixture", description: "Synthetic source",
    package_identity: packageIdentity, compatibility, dependencies: [], provided_capabilities: ["search"],
    inventory_sha256: hash(json(files)), aggregate_sha256: hash(canonicalAggregateFrame(files)), files,
    totals: { files: 1, bytes: files[0].bytes, transfer_bytes: files[0].bytes }, provenance,
    generator: { name: "failure-test", version: "1", candidate_sha: "0".repeat(40) },
  };
  const entry = {
    pack_id: manifest.pack_id, pack_version: version,
    manifest_path: `packs/${version}/manifest.json`, manifest_sha256: hash(json(manifest)),
    dependencies: [], provided_capabilities: ["search"], files: 1,
    bytes: files[0].bytes, transfer_bytes: files[0].bytes, ...provenance,
  };
  return { manifest, entry, body };
}

class MemoryCaches {
  stores = new Map();
  async open(name) {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    const data = this.stores.get(name);
    return {
      put: async (key, response) => data.set(String(key), response.clone()),
      match: async (key) => data.get(String(key))?.clone(),
      keys: async () => [...data.keys()].map((url) => ({ url })),
    };
  }
  async keys() { return [...this.stores.keys()]; }
  async has(name) { return this.stores.has(name); }
  async delete(name) { return this.stores.delete(name); }
}

async function setup() {
  const registry = new MemoryPhysicalPackRegistry();
  const caches = new MemoryCaches();
  const bytes = createCacheStoragePhysicalByteStore(caches);
  const versions = new Map(["v1", "v2"].map((version) => [version, fixture(version)]));
  const manager = new PhysicalPackManager({
    registry, byteStore: bytes, digestService: createWebDigestService(webcrypto), baseUrl,
    packageManifest: { schema_version: 1, packages: [{ id: packageIdentity.package_id, sha256: packageIdentity.content_sha256 }] },
    sourceLoader: {
      async fetch(input) {
        const path = new URL(input, baseUrl).pathname;
        const version = path.split("/")[2];
        const value = versions.get(version);
        assert.ok(value, `Unexpected source: ${path}`);
        return new Response(path.endsWith("/files/data/search/manifest.json") ? value.body : json(value.manifest), {
          headers: { "content-type": "application/json" },
        });
      },
    },
  });
  await manager.initialize();
  const select = (version) => {
    manager.catalog = { catalog_version: version, packs: [versions.get(version).entry] };
    manager.catalogUrl = `${baseUrl}catalog.json`;
  };
  select("v1");
  return { registry, caches, bytes, manager, select };
}

async function assertActive(scenario, version) {
  const record = await scenario.registry.getRecord("search-verses");
  assert.equal(record.pack_version, version);
  assert.ok(["active", "rollback_available"].includes(record.state));
  assert.equal(await scenario.bytes.storeExists(record.active_cache), true);
  const result = await scenario.manager.verifyStoredPack({ cacheName: record.active_cache, manifest: record.active_manifest });
  assert.equal(result.files, 1);
  return record;
}

export { setup, assertActive, hash };
