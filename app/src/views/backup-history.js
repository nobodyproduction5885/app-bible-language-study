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

function latestState(site, manual) {
  const result = manual?.locations[site.source];
  // The scheduled check may predate a manual sync. Supersede only that
  // older pending report, and only for the exact versions just verified.
  if (site.source === "cloud" && site.state === "pending" && result?.state === "done"
      && Date.parse(site.checked) < Date.parse(result.finished)
      && ["Notes", "Settings"].every(kind => site.versions[kind][0]?.time === manual.started)) {
    return "synced";
  }
  return site.state;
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
    const state = latestState(site, data.manual);
    const badge = node("span", "bh-state", states[state] || "Unknown");
    badge.dataset.ok = String(["ready", "synced"].includes(state));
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

const inProgress = ["waiting", "saving", "syncing"];
const sources = Object.keys(labels);

function drawRun(panel, run) {
  panel.hidden = !run;
  if (!run) return;
  const rows = run.locations;
  const finished = sources.filter(source => rows[source].state === "done").length;
  const failed = sources.some(source => rows[source].state === "failed");
  const pending = rows.cloud.state === "pending";
  const active = sources.some(source => inProgress.includes(rows[source].state));
  const title = node("div", "bh-run-title");
  title.append(node("strong", "", active ? "Backing up…" : failed ? "Backup incomplete" :
    pending ? "Waiting for OneDrive" : "Manual backup complete"),
    node("span", "", finished + " of 3 verified"));
  const statusNames = { waiting: "Waiting", saving: "Saving…", syncing: "Syncing…",
    failed: "Failed", pending: "Pending" };
  panel.replaceChildren(title);
  for (const source of sources) {
    const row = rows[source];
    const item = node("div", "bh-run-row");
    const done = row.state === "done";
    const state = node("span", "bh-run-state", done ?
      (source === "cloud" ? "Synced" : "Saved") : statusNames[row.state]);
    state.dataset.state = row.state;
    const ended = node("time", "", done ? full.format(new Date(row.finished)) : "—");
    if (done) ended.dateTime = row.finished;
    item.append(node("span", "", short[source]), state, ended);
    panel.append(item);
  }
  if (pending || failed) panel.append(node("p", "", pending ?
    "Keep OneDrive online. The scheduled job will retry. Refresh to check again." :
    "Check your drives and OneDrive, then try again. Earlier backups are safe."));
}

export function backupSection(request) {
  const section = node("section", "my-data-section bh");
  const header = node("div", "bh-header");
  const refresh = button("Refresh");
  header.append(node("h4", "", "Backups"), refresh);
  const results = node("div", "bh-results");
  const status = node("div", "bh-status");
  status.setAttribute("role", "status");
  const actions = node("div", "bh-controls");
  const backup = button("Back Up Now", "bh-now");
  const history = button("View backup history", "bh-history");
  const progress = node("div", "bh-run");
  progress.hidden = true;
  progress.setAttribute("role", "status");
  actions.append(backup, history);
  section.append(header, actions, status, progress, results);
  let data, timer, rendered;
  function controls(busy) {
    const disabled = busy || !data;
    refresh.disabled = busy;
    backup.disabled = disabled;
    history.disabled = disabled || !data.locations.some(x => x.versions.Notes.length || x.versions.Settings.length);
  }
  function update(run) {
    const key = JSON.stringify(run);
    if (key !== rendered) {
      drawRun(progress, run);
      rendered = key;
    }
    const active = run && sources.some(source => inProgress.includes(run.locations[source].state));
    controls(!!active);
    backup.textContent = active ? "Backing up…" : "Back Up Now";
    if (active) {
      timer = setTimeout(() => {
        if (section.isConnected) void load(true);
      }, 900);
    }
  }
  async function load(polling = false) {
    clearTimeout(timer);
    controls(true);
    if (!polling) status.textContent = "Checking backup locations…";
    try {
      data = await request({ action: "list" });
      const checks = node("details", "bh-reports");
      checks.open = !!results.querySelector("details")?.open;
      const summary = node("summary", "", "Last checks");
      checks.append(summary, report(data), node("p", "",
        "These are the scheduled check times. Scheduled jobs save changes automatically. Back Up Now creates a new version of both notes and settings. OneDrive lists synced copies only."));
      results.replaceChildren(node("h5", "", "Latest versions"), overview(data), checks);
      const last = data.lastRestore;
      status.textContent = "";
      if (last?.time && labels[last.source]) {
        status.textContent = last.outcome === "restored" ? last.kind + " restored from " +
          labels[last.source] + " · " + stamp(last.version) + " (restored " + stamp(last.time) + ")" :
          last.outcome === "unchanged" ? "That version is already in use." :
          "The last restore failed. Check that other reader windows are closed, then retry.";
      }
      update(data.manual);
    } catch (error) {
      data = null;
      results.replaceChildren();
      update(null);
      status.textContent = errorText(error);
    }
  }
  backup.addEventListener("click", async () => {
    if (backup.disabled) return;
    controls(true);
    progress.hidden = true;
    rendered = null;
    backup.textContent = "Backing up…";
    status.textContent = "Saving your latest notes and settings…";
    try {
      const result = await request({ action: "backup" });
      status.textContent = "";
      update(result.manual);
    } catch (error) {
      backup.textContent = "Back Up Now";
      status.textContent = "Backup could not start. " + errorText(error);
      controls(false);
    }
  });
  refresh.addEventListener("click", () => load());
  history.addEventListener("click", () => historyDialog(data, request, history));
  void load();
  return section;
}
