// Small in-memory edition for the normal reader startup path.
const translation = { id: "sample", name: "Sample", short_name: "Sample" };
const book = { id: "garden", name: "Garden", chapters: 1 };

export const documents = {
  "./data/manifest.json": { books: [book], translations: [translation], optional_datasets: {} },
  "./data/package-manifest.json": { packages: [], feature_packs: [] },
  "./data/distribution-manifest.json": {
    kind: "bibleapp:distribution-manifest", schema_version: 1, distribution_id: "fixture",
    physical_data_mode: "bundled_static_data", complete_offline: true, bundled_fallback: false,
    bundled_package_ids: ["sample"], immutable_base_feature_pack_ids: [], managed_optional_pack_ids: [],
    package_manifest: {
      path: "data/package-manifest.json", schema_version: 1, package_id: "sample", content_sha256: "sha256:" + "0".repeat(64),
    },
  },
  "./data/verses/sample/garden.json": { book, translation, chapters: { 1: { 1: "A fictional garden." } } },
};
