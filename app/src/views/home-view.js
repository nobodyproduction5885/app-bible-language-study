import { homeReadingContext, homeStudySnapshot } from "../home-model.js";

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function card(title, id) {
  const section = element("section", "home-card");
  const heading = element("h3", "home-card-heading", title);
  heading.id = id;
  section.setAttribute("aria-labelledby", id);
  section.append(heading);
  return section;
}

function action(label, onClick) {
  const button = element("button", "home-action", label);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

export function refreshHomeSnapshot(home, state) {
  const snapshot = homeStudySnapshot(state);
  for (const [key, count] of Object.entries(snapshot)) {
    const node = home.querySelector(`[data-home-count="${key}"]`);
    if (node) node.textContent = count.toLocaleString();
  }
  const message = home.querySelector(".home-snapshot-note");
  if (message) message.textContent = snapshot.marks + snapshot.interpretations + snapshot.speech
    ? "Saved in this profile. Favorites are included in Tags."
    : "Your study starts here. Save a Tag, Interpretation or speech attribution in the Reader.";
}

export function createHomeView({ state, resumeRoute, exploreRoute, onContinue, onExplore, shortcuts }) {
  const home = element("div", "home-view");
  const resume = card("Continue reading", "home-reading-title");
  const reading = homeReadingContext(state.manifest, resumeRoute, state);
  resume.append(element("p", "home-translation", reading?.translation || "Reader"));
  resume.append(element("p", "home-reference", reading?.reference || "Open your reading location"));
  if (reading?.excerpt) resume.append(element("p", "home-excerpt", reading.excerpt));
  resume.append(action("Continue reading", onContinue));

  const snapshot = card("Study snapshot", "home-snapshot-title");
  const metrics = element("dl", "home-metrics");
  for (const [key, label] of [["marks", "Tags"], ["favorites", "Favorites"], ["interpretations", "Interpretations"], ["speech", "Speech attributions"]]) {
    const metric = element("div", "home-metric");
    const value = element("dd", "home-metric-count");
    value.dataset.homeCount = key;
    metric.append(element("dt", "home-metric-label", label), value);
    metrics.append(metric);
  }
  snapshot.append(metrics, element("p", "home-snapshot-note"));
  home.append(resume, snapshot);

  const exploration = homeReadingContext(state.manifest, exploreRoute);
  if (exploration) {
    const explore = card("Something to study", "home-explore-title");
    explore.append(element("p", "home-translation", exploration.translation));
    explore.append(element("p", "home-reference", exploration.reference));
    explore.append(element("p", "home-prompt", "Read this passage. What stands out? Save a Favorite or an Inquiry to return to it."));
    explore.append(action("Open passage", onExplore));
    home.append(explore);
  }

  const links = card("Study tools", "home-tools-title");
  const grid = element("div", "home-action-grid");
  for (const { id, contract, run } of shortcuts) {
    const button = action(contract.label, run);
    button.classList.add("ui-action-control");
    button.dataset.uiAction = id;
    button.title = contract.tip;
    grid.append(button);
  }
  links.append(grid);
  home.append(links);
  refreshHomeSnapshot(home, state);
  return home;
}
