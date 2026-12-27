/**
 * Reader-side candidate inspection for bible3d.study-preview/1.
 *
 * Transport validation is deliberately NOT content, rights, issuer, or display
 * authorization. This module performs no I/O, storage, navigation, or DOM work.
 * An unreviewed preview remains blocked even when all bytes and references match.
 */
import { normalizeTarget } from "./semantic-targets.js";

const MAX_MANIFEST_BYTES = 128_000;
const MAX_PNG_BYTES = 8_000_000;
const MAX_SIDE = 2048;
const PREVIEW_SCHEMA = "bible3d.study-preview/1";
const PREVIEW_STATUS = "PREVIEW_ONLY_NOT_READER_ACCEPTED";
const UNRESOLVED = "UNRESOLVED_REQUIRES_READER_SOURCE_AND_RIGHTS_CHECK";
const SOURCE_STATUS = "observed_repository_text_not_reader_binding";
const DISCLAIMER = "Derived, unreviewed reconstruction preview; not a verified source illustration or approved Bible Reader import.";
const SHA256 = /^[a-f0-9]{64}$/;
const SHA1 = /^[a-f0-9]{40}$/;
const ID = /^[a-z][a-z0-9._-]{0,95}$/;
const BUILD_ID = /^run-[a-f0-9]{32}$/;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function fail(code) { throw new TypeError("Derived illustration preview: " + code); }
function isObject(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function shape(value, fields, name) {
  if (!isObject(value)) fail("invalid_" + name);
  const received = Object.keys(value).sort();
  const expected = [...fields].sort();
  if (received.length !== expected.length || received.some((key, i) => key !== expected[i])) fail("invalid_" + name + "_fields");
  return value;
}
function word(value, pattern, name) {
  if (typeof value !== "string" || !pattern.test(value)) fail("invalid_" + name);
  return value;
}
function equalData(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((v, i) => equalData(v, right[i]));
  if (!isObject(left) || !isObject(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((k) => Object.hasOwn(right, k) && equalData(left[k], right[k]));
}
function u32(bytes, at) { return (bytes[at] * 0x1000000 + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3]) >>> 0; }
function crc32(bytes, first, last) {
  let crc = -1;
  for (let i = first; i < last; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
}
function inspectPng(bytes) {
  if (bytes.length < 57 || PNG_SIGNATURE.some((value, i) => bytes[i] !== value)) fail("invalid_png_signature");
  let offset = 8, chunks = 0, hasImageData = false, hasEnd = false, width = null, height = null;
  while (offset + 12 <= bytes.length) {
    if (++chunks > 4096) fail("png_too_many_chunks");
    const size = u32(bytes, offset);
    const finish = offset + size + 12;
    if (size > MAX_PNG_BYTES || finish > bytes.length) fail("invalid_png_chunk_length");
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (u32(bytes, finish - 4) !== crc32(bytes, offset + 4, finish - 4)) fail("png_crc_mismatch");
    if (chunks === 1) {
      if (type !== "IHDR" || size !== 13) fail("invalid_png_header");
      width = u32(bytes, offset + 8); height = u32(bytes, offset + 12);
      if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) fail("png_dimensions_exceed_limit");
      if (bytes[offset + 16] !== 8 || bytes[offset + 17] !== 6 || bytes[offset + 18] !== 0 || bytes[offset + 19] !== 0 || bytes[offset + 20] !== 0) fail("unsupported_png_format");
    } else if (type === "IHDR" || type === "acTL" || type === "fcTL" || type === "fdAT") fail("unsupported_png_chunk");
    if (type === "IDAT") hasImageData = true;
    if (type === "IEND") {
      if (size !== 0 || !hasImageData || finish !== bytes.length) fail("invalid_png_end");
      hasEnd = true; break;
    }
    offset = finish;
  }
  if (!hasEnd) fail("missing_png_end");
  return { width, height };
}
function inspectManifest(input) {
  const m = shape(input, ["schema", "status", "asset_id", "hypothesis_id", "source_brief_sha256", "source", "producer", "image", "reviews", "reader_binding", "quote_text_included", "scripts_included", "disclaimer"], "manifest");
  let raw;
  try { raw = JSON.stringify(m); } catch { fail("unserializable_manifest"); }
  if (typeof raw !== "string" || new TextEncoder().encode(raw).length > MAX_MANIFEST_BYTES) fail("manifest_too_large");
  if (m.schema !== PREVIEW_SCHEMA || m.status !== PREVIEW_STATUS || m.reader_binding !== UNRESOLVED || m.quote_text_included !== false || m.scripts_included !== false || m.disclaimer !== DISCLAIMER) fail("preview_authority_mismatch");
  word(m.asset_id, ID, "asset_id"); word(m.hypothesis_id, ID, "hypothesis_id"); word(m.source_brief_sha256, SHA256, "source_brief_hash");
  const source = shape(m.source, ["repository", "repository_commit", "verse_file", "verse_file_git_blob_sha1", "edition_metadata", "rights_manifest", "target", "status", "quotes_included"], "source");
  if (source.repository !== "Nobodyworld/app-bible-language-study" || source.edition_metadata !== "app/data/text-editions.json" || source.rights_manifest !== "app/data/source-manifest.json" || source.status !== SOURCE_STATUS || source.quotes_included !== false) fail("unrecognized_source_authority");
  word(source.repository_commit, SHA1, "source_commit"); word(source.verse_file_git_blob_sha1, SHA1, "source_blob");
  const target = shape(source.target, ["schema_version", "target_type", "target_id", "translation_id", "edition_id", "testament", "reference"], "target");
  if (target.schema_version !== 2 || target.target_type !== "verse_range" || target.translation_id !== target.edition_id) fail("unsupported_target_kind");
  const ref = shape(target.reference, ["book_id", "chapter", "verse_start", "verse_end"], "reference");
  if (![ref.chapter, ref.verse_start, ref.verse_end].every(Number.isSafeInteger) || ref.verse_end - ref.verse_start > 100) fail("unsafe_passage_coordinates");
  const normalized = normalizeTarget(target);
  if (!normalized || !equalData(normalized, target)) fail("noncanonical_target");
  if (source.verse_file !== "app/data/verses/" + target.translation_id + "/" + ref.book_id + ".json") fail("source_locator_mismatch");
  const producer = shape(m.producer, ["build_id", "recipe_sha256", "model_sha256"], "producer");
  word(producer.build_id, BUILD_ID, "build_id"); word(producer.recipe_sha256, SHA256, "recipe_hash"); word(producer.model_sha256, SHA256, "model_hash");
  const image = shape(m.image, ["path", "bytes", "sha256", "width", "height", "media_type"], "image");
  if (image.path !== "preview.png" || image.media_type !== "image/png" || !Number.isSafeInteger(image.bytes) || image.bytes < 57 || image.bytes > MAX_PNG_BYTES || !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) || image.width < 1 || image.height < 1 || image.width > MAX_SIDE || image.height > MAX_SIDE) fail("invalid_image_descriptor");
  word(image.sha256, SHA256, "image_hash");
  const reviews = shape(m.reviews, ["editorial", "visual", "rights", "consumer"], "reviews");
  if (Object.values(reviews).some((value) => value !== "NOT_REVIEWED")) fail("untrusted_review_promotion");
  return { target: normalized, source, producer, image };
}
function contextStatus(target, reader) {
  if (reader == null) return "NOT_CHECKED";
  if (!isObject(reader) || !isObject(reader.target)) return "UNAVAILABLE_MISSING_READER_SELECTION";
  const selected = normalizeTarget(reader.target);
  if (!selected || !equalData(selected, target)) return "UNAVAILABLE_TARGET_MISMATCH";
  if (reader.translation_id !== target.translation_id) return "UNAVAILABLE_EDITION_MISMATCH";
  const chapter = reader.verseBook?.chapters?.[String(target.reference.chapter)];
  if (reader.verseBook?.book?.id !== target.reference.book_id || !chapter) return "UNAVAILABLE_SOURCE_MISSING";
  for (let v = target.reference.verse_start; v <= target.reference.verse_end; v++) {
    if (typeof chapter[String(v)] !== "string" || !chapter[String(v)].trim()) return "UNAVAILABLE_VERSE_MISSING";
  }
  // This is target/verse presence only. It neither authenticates the source
  // revision nor grants text, rights, or historical review authority.
  return "READABLE_PASSAGE_PRESENT_NOT_SOURCE_AUTHENTICATED";
}

export async function inspectBible3DPreview(manifest, imageBytes, readerContext = null) {
  let checked;
  try {
    checked = inspectManifest(manifest);
    const bytes = imageBytes instanceof Uint8Array ? imageBytes : imageBytes instanceof ArrayBuffer ? new Uint8Array(imageBytes) : null;
    if (!bytes || bytes.length !== checked.image.bytes || bytes.length > MAX_PNG_BYTES) fail("image_size_mismatch");
    const dimensions = inspectPng(bytes);
    if (checked.image.width !== dimensions.width || checked.image.height !== dimensions.height) fail("image_dimensions_mismatch");
    if (!globalThis.crypto?.subtle) fail("sha256_unavailable");
    const actualHash = Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes)), (v) => v.toString(16).padStart(2, "0")).join("");
    if (actualHash !== checked.image.sha256) fail("image_hash_mismatch");
  } catch (error) {
    const reason = error instanceof TypeError && error.message.startsWith("Derived illustration preview: ") ? error.message.slice(30) : "invalid_preview";
    return Object.freeze({ status: "unavailable", reason, display: "BLOCKED", writes_performed: false });
  }
  return Object.freeze({
    status: "transport_valid",
    schema: PREVIEW_SCHEMA,
    target_id: checked.target.target_id,
    source_context: contextStatus(checked.target, readerContext),
    image_sha256: checked.image.sha256,
    producer_build_id: checked.producer.build_id,
    display: "BLOCKED_UNREVIEWED",
    reader_import: "NOT_IMPLEMENTED",
    source_version_authority: "NOT_ESTABLISHED",
    editorial_review: "NOT_REVIEWED",
    rights_review: "NOT_REVIEWED",
    writes_performed: false,
  });
}
