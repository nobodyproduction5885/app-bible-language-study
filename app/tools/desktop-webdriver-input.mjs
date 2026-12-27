import assert from "node:assert/strict";

const ELEMENT_ID = "element-6066-11e4-a52e-4f735466cecf";

// These two functions are serialized into the isolated test WebView. They only
// inspect geometry, never modify the app, dismiss overlays, or synthesize input.
export function desktopTargetState(selector) {
  const target = document.querySelector(selector);
  const describe = node => node ? {
    tag: node.tagName?.toLowerCase(), id: node.id || "",
    classes: String(node.className || "").slice(0, 240), role: node.getAttribute?.("role") || "",
  } : null;
  if (!target || !target.isConnected || !target.getClientRects().length) {
    return { ready: false, reason: "missing-or-not-rendered", target: describe(target) };
  }
  const rect = target.getClientRects()[0];
  const left = Math.max(0, Math.min(rect.x, rect.x + rect.width));
  const right = Math.min(innerWidth, Math.max(rect.x, rect.x + rect.width));
  const top = Math.max(0, Math.min(rect.y, rect.y + rect.height));
  const bottom = Math.min(innerHeight, Math.max(rect.y, rect.y + rect.height));
  const point = { x: Math.floor((left + right) / 2), y: Math.floor((top + bottom) / 2) };
  const inView = right > left && bottom > top;
  const hit = inView ? document.elementFromPoint(point.x, point.y) : null;
  const unobscured = Boolean(hit && (hit === target || target.contains(hit)));
  const usable = !document.hidden && !target.disabled && !target.closest("[hidden], [inert], [aria-hidden='true']");
  const ancestors = [];
  for (let node = hit; node && ancestors.length < 4; node = node.parentElement) ancestors.push(describe(node));
  return {
    ready: inView && unobscured && usable,
    reason: !usable ? "hidden-or-disabled" : !inView ? "outside-viewport" : unobscured ? "ready" : "occluded",
    target: describe(target), blocker: unobscured ? null : ancestors, point,
    geometry: [rect.x, rect.y, rect.width, rect.height, scrollX, scrollY,
      document.querySelector("#chapterContent")?.scrollTop || 0,
      document.querySelector("#detailContent")?.scrollTop || 0],
    route: location.hash, visibility: document.visibilityState, focused: document.hasFocus(),
  };
}

export function desktopNeutralPoint() {
  // Do not park on Reader text, Study, a tooltip trigger or an interactive control.
  // Prefer a verified empty edge of the application chrome, not an assumed pixel.
  for (const [x, y] of [[2, 2], [innerWidth - 3, 2], [2, innerHeight - 3], [innerWidth - 3, innerHeight - 3]]) {
    if (x < 0 || y < 0 || document.hidden) continue;
    const hit = document.elementFromPoint(x, y);
    if (hit && !hit.closest("a, button, input, select, textarea, [tabindex], [role='button'], [data-tooltip], #chapterContent, #detailPane, dialog")) {
      return { x, y };
    }
  }
  return null;
}

export async function parkDesktopPointer(client) {
  const point = await client.execute(`return (${desktopNeutralPoint.toString()})();`);
  assert.ok(point, "No visible neutral desktop-test pointer position is available");
  await client.request("POST", `/session/${client.sessionId}/actions`, { actions: [{
    type: "pointer", id: "polish-pointer", parameters: { pointerType: "mouse" },
    actions: [{ type: "pointerMove", duration: 0, origin: "viewport", ...point }],
  }] });
  return point;
}

export async function prepareDesktopPointerTarget(client, selector, { timeoutMs = 8000 } = {}) {
  assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30000, "A bounded pointer wait is required");
  const scrollToTarget = () => client.execute(`
    const target = document.querySelector(arguments[0]);
    if (target) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    return Boolean(target);
  `, [selector]);
  await scrollToTarget();
  const deadline = Date.now() + timeoutMs;
  let previous = null, stable = 0, last = null;
  do {
    last = await client.execute(`return (${desktopTargetState.toString()})(arguments[0]);`, [selector]);
    const geometry = last.ready ? JSON.stringify(last.geometry) : null;
    stable = geometry && geometry === previous ? stable + 1 : 0;
    previous = geometry;
    if (last.ready && stable >= 2) return last;
    // Restoring Study history can move a newly rendered control after the first scroll.
    if (last.reason === "outside-viewport") await scrollToTarget();
    await new Promise(resolve => setTimeout(resolve, 75));
  } while (Date.now() < deadline);
  const error = new Error(`Desktop pointer target did not settle or remained obstructed: ${selector}`);
  error.code = "DESKTOP_POINTER_TARGET_BLOCKED";
  error.desktopInput = { selector, observation: last };
  throw error;
}

export async function activateDesktopElement(client, selector, key = null) {
  if (!key) await prepareDesktopPointerTarget(client, selector);
  const node = await client.request("POST", `/session/${client.sessionId}/element`, { using: "css selector", value: selector });
  const id = node[ELEMENT_ID];
  assert.ok(id, `${selector} must resolve through WebDriver`);
  try {
    // Never replace native hit testing with DOM click(), force, or an automatic retry.
    await client.request("POST", `/session/${client.sessionId}/element/${id}/${key ? "value" : "click"}`, key ? { text: key, value: [key] } : {});
  } catch (error) {
    try { error.desktopInput = { selector, observation: await client.execute(`return (${desktopTargetState.toString()})(arguments[0]);`, [selector]) }; }
    catch { /* Keep the original WebDriver error when diagnostic readback fails. */ }
    throw error;
  }
}

export async function hoverDesktopElement(client, selector) {
  await prepareDesktopPointerTarget(client, selector);
  const node = await client.request("POST", `/session/${client.sessionId}/element`, { using: "css selector", value: selector });
  assert.ok(node[ELEMENT_ID], `${selector} must resolve through WebDriver`);
  await client.request("POST", `/session/${client.sessionId}/actions`, { actions: [{
    type: "pointer", id: "polish-pointer", parameters: { pointerType: "mouse" },
    actions: [{ type: "pointerMove", duration: 100, origin: node, x: 0, y: 0 }],
  }] });
}

export function desktopRouteReady(hash, selector) {
  const [, , translation, book, chapter, verse] = hash.split("/");
  const target = document.querySelector(selector);
  return location.hash === hash && document.querySelector("#translationSelect")?.value === translation &&
    document.querySelector("#bookSelect")?.value === book && document.querySelector("#chapterSelect")?.value === chapter &&
    document.querySelector("#statusText")?.textContent.includes("data loaded") &&
    target?.closest(".verse-row")?.dataset.refKey === `${book}:${chapter}:${verse}`;
}

export async function navigateDesktopReader(client, hash, selector) {
  assert.match(hash, /^#\/read\/[^/]+\/[^/]+\/\d+\/\d+$/, "A full Reader route is required");
  await parkDesktopPointer(client);
  await client.execute("location.hash=arguments[0]; return true;", [hash]);
  // A selector can already exist in the previous chapter. Verify rendered reference
  // identity as well as location.hash before measuring or activating the new verse.
  await client.waitFor(`return (${desktopRouteReady.toString()})(arguments[0], arguments[1]);`, [hash, selector]);
}
