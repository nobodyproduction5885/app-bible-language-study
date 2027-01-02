// Desktop-only. Keep native backup metadata and JSON import/export separate.
const labels = { primary: "Primary (C:)", secondary: "Second drive (D:)", cloud: "OneDrive" };
const short = { primary: "PC (C:)", secondary: "Drive D:", cloud: "OneDrive" };
const states = { ready: "OK", synced: "Synced", stale: "Overdue", attention: "Check", pending: "Pending",
  unknown: "Unknown", unavailable: "Offline" };
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const stamp = value => full.format(new Date(value));

function node(tag, cls = "", text = "") {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}

function button(text, cls = "") {
  const element = node("button", "mini-button " + cls, text);
  element.type = "button";
  return element;
}

function when(version) {
  const cell = node("td");
  if (version) {
    const instant = new Date(version.time);
    const time = node("time", "", date.format(instant));
    time.dateTime = version.time;
    time.title = stamp(version.time);
    time.append(node("span", "", clock.format(instant)));
    cell.append(time);
  } else cell.textContent = "—";
  return cell;
}

function overview(data) {
  const table = node("table", "bh-table");
  table.setAttribute("aria-label", "Latest available backups in local time");
  const head = table.createTHead().insertRow();
  for (const title of ["Location", "Notes", "Settings"]) {
    const th = node("th", "", title);
    th.scope = "col";
    head.append(th);
  }
  const body = table.createTBody();
  for (const site of data.locations) {
    const row = body.insertRow();
    const name = node("th", "", short[site.source]);
    name.scope = "row";
    const badge = node("span", "bh-state", states[site.state] || "Unknown");
    badge.dataset.ok = String(["ready", "synced"].includes(site.state));
    name.append(badge);
    row.append(name, when(site.versions.Notes[0]), when(site.versions.Settings[0]));
  }
  return table;
}

function report(data) {
  const wrap = node("div", "bh-checks");
  for (const site of data.locations) {
    const row = node("div");
    row.append(node("span", "", labels[site.source]), node("span", "",
      site.checked ? stamp(site.checked) : "No report"));
    wrap.append(row);
  }
  return wrap;
}

function chooser(label) {
  const holder = node("label", "bh-field", label);
  const select = node("select");
  holder.append(select);
  return { holder, select };
}

function errorText(error) {
  return error?.message || "The backup service is unavailable. Check the local backup tools and try again.";
}

function historyDialog(data, request, invoker) {
  const dialog = node("dialog", "bh-dialog");
  dialog.setAttribute("aria-labelledby", "bh-title");
  const title = node("h3", "", "Backup history");
  title.id = "bh-title";
  const subtitle = node("p", "bh-muted", "Choose what to restore. Times are shown in your local time zone.");
  const tabs = node("div", "bh-tabs");
  const notes = button("Notes"), settings = button("Settings");
  tabs.append(notes, settings);
  const location = chooser("Backup location");
  const version = chooser("Saved version");
  const fields = node("div", "bh-fields");
  fields.append(tabs, location.holder, version.holder);
  let kind = "Notes", generation = 0, prepared = null, confirming = false, busy = false;
  const summary = node("div", "bh-preview");
  summary.setAttribute("role", "status");
  const warning = node("p", "bh-warning");
  warning.hidden = true;
  const actions = node("div", "bh-actions");
  const cancel = button("Close");
  const restore = button("Review restore", "primary-action");
  restore.disabled = true;
  actions.append(cancel, restore);
  dialog.append(title, subtitle, fields, summary, warning, actions);

  function close() {
    if (busy) return;
    generation++;
    dialog.close();
    dialog.remove();
    invoker.focus();
  }

  async function preview() {
    const seq = ++generation;
    prepared = null;
    restore.disabled = true;
    warning.hidden = true;
    if (!version.select.value) {
      summary.textContent = "No versions available here. Try another location or refresh the backup list.";
      return;
    }
    const selection = { source: location.select.value, kind, name: version.select.value };
    summary.textContent = "Verifying the selected archive…";
    try {
      const item = await request({ action: "preview", ...selection });
      if (seq !== generation) return;
      const counts = item.stats;
      const description = kind === "Notes" ?
        counts.passage_writeups + " write-ups · " + counts.passage_writeup_drafts + " drafts · " +
          counts.token_renderings + " word interpretations · " + counts.verse_drafts + " verse drafts" :
        "Theme, word highlights, comparison mode, study panel width and help preferences.";
      summary.replaceChildren(node("strong", "", item.same ? "Already in use" : "Verified backup"),
        node("p", "", description));
      prepared = { ...selection, time: item.time, digest: item.digest };
      restore.disabled = item.same;
    } catch (error) {
      if (seq === generation) summary.textContent = errorText(error);
    }
  }

  function versions() {
    const site = data.locations.find(x => x.source === location.select.value);
    const items = site?.versions[kind] || [];
    version.select.replaceChildren(...items.map((item, i) =>
      new Option(stamp(item.time) + (i === 0 ? " · Latest" : ""), item.name)));
    if (!items.length) version.select.add(new Option("No available versions", ""));
    version.select.disabled = items.length === 0;
    void preview();
  }

  function choose(next) {
    kind = next;
    notes.setAttribute("aria-pressed", String(kind === "Notes"));
    settings.setAttribute("aria-pressed", String(kind === "Settings"));
    const previous = location.select.value;
    location.select.replaceChildren(...data.locations.map(site => {
      const n = site.versions[kind].length;
      const option = new Option(labels[site.source] + " · " + n + (n === 1 ? " version" : " versions"), site.source);
      option.disabled = n === 0;
      return option;
    }));
    const usable = data.locations.filter(site => site.versions[kind].length);
    location.select.value = usable.find(site => site.source === previous)?.source || usable[0]?.source || "primary";
    versions();
  }

  function review(on) {
    confirming = on;
    fields.hidden = on;
    warning.hidden = !on;
    title.textContent = on ? "Restore " + kind.toLowerCase() + "?" : "Backup history";
    subtitle.textContent = on ? labels[prepared.source] + " · " + stamp(prepared.time) :
      "Choose what to restore. Times are shown in your local time zone.";
    warning.textContent = (kind === "Notes" ?
      "This replaces all saved study data, including tags, drafts and reading position. Settings will stay as they are." :
      "This replaces the reader’s display preferences. Notes and drafts will stay as they are.") +
      " The app will save a recovery copy of your current version, close and reopen. Close any other reader windows first.";
    cancel.textContent = on ? "Back" : "Close";
    restore.textContent = on ? "Restore and restart" : "Review restore";
    restore.classList.toggle("danger-button", on);
    cancel.focus();
  }

  notes.addEventListener("click", () => choose("Notes"));
  settings.addEventListener("click", () => choose("Settings"));
  location.select.addEventListener("change", versions);
  version.select.addEventListener("change", preview);
  cancel.addEventListener("click", () => confirming ? review(false) : close());
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") event.stopPropagation();
  });
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    if (!busy) close();
  });
  restore.addEventListener("click", async () => {
    if (!prepared || busy) return;
    if (!confirming) return review(true);
    busy = cancel.disabled = restore.disabled = true;
    summary.textContent = "Saving your work and preparing to restart…";
    const { source, name, digest } = prepared;
    try {
      await request({ action: "restore", source, kind, name, digest });
    } catch (error) {
      busy = cancel.disabled = false;
      review(false);
      prepared = null;
      summary.textContent = errorText(error);
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  choose(kind);
}

export function backupSection(request) {
  const section = node("section", "my-data-section bh");
  const header = node("div", "bh-header");
  const refresh = button("Refresh");
  header.append(node("h4", "", "Automatic backups"), refresh);
  const results = node("div", "bh-results");
  const status = node("div", "bh-status");
  status.setAttribute("role", "status");
  const history = button("View backup history", "bh-history");
  history.disabled = true;
  section.append(header, status, results, history);
  let data;
  async function load() {
    refresh.disabled = history.disabled = true;
    status.textContent = "Checking backup locations…";
    try {
      data = await request({ action: "list" });
      const checks = node("details", "bh-reports");
      const summary = node("summary", "", "Last checks");
      checks.append(summary, report(data), node("p", "",
        "New versions are saved when data changes. The table shows when each version was created. OneDrive lists synced copies only."));
      results.replaceChildren(overview(data), checks);
      const last = data.lastRestore;
      status.textContent = "";
      if (last?.time && labels[last.source]) {
        status.textContent = last.outcome === "restored" ? last.kind + " restored from " +
          labels[last.source] + " · " + stamp(last.version) + " (restored " + stamp(last.time) + ")" :
          last.outcome === "unchanged" ? "That version is already in use." :
          "The last restore failed. Check that other reader windows are closed, then retry.";
      }
      history.disabled = !data.locations.some(x => x.versions.Notes.length || x.versions.Settings.length);
    } catch (error) {
      results.replaceChildren();
      status.textContent = errorText(error);
    } finally {
      refresh.disabled = false;
    }
  }
  refresh.addEventListener("click", load);
  history.addEventListener("click", () => historyDialog(data, request, history));
  void load();
  return section;
}
