import { nextTheorySessionSequence, projectTheoryPicker } from "./theory-working-set.js";

const lab = Object.freeze({ profile: "lab" });
export const GENERAL_TOPIC_QUESTION = "What does this Scripture teach?";

// Search only filters the accepted personal ordering. It never ranks truth,
// review strength, popularity, or agreement with a theological statement.
export function projectAuthoringPicker(working, query = "") {
  const picker = projectTheoryPicker(working, lab);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return picker.theory_ids.map(id => {
    const theory = working.theories.find(item => item.id === id);
    const topic = working.topics.find(item => item.id === theory.topic_id);
    const current = working.current_versions.find(item => item.theory_id === id);
    const version = working.theory_versions.find(item => item.id === current.theory_version_id);
    const group = ["active", "pinned", "recent", "remaining"].find(key => picker[key].includes(id));
    return Object.freeze({ theory, topic, version, group });
  }).filter(({ topic, version }) => words.every(word => (version.statement + " " + topic.question).toLowerCase().includes(word)));
}

export function selectedAuthoringTopic(working, preferredId = null) {
  const activeTopic = working.theories.find(item => item.id === working.active_theory_id)?.topic_id;
  return working.topics.find(item => item.id === preferredId) || working.topics.find(item => item.id === activeTopic) || working.topics[0] || null;
}

export function theoryAuthoringCommand(working, type, values) {
  if (!["create_theory", "revise_theory", "set_active_theory", "set_theory_pinned"].includes(type)) throw new TypeError("Unsupported authoring command");
  return { ...values, id: "command:theory-authoring:" + nextTheorySessionSequence(working), type };
}

export function createAuthoredTheoryCommand(working, { statement, topic_id = null, topic_question = null }) {
  const sequence = nextTheorySessionSequence(working);
  const topic = topic_id === null ? { id: "topic:local:" + sequence, question: topic_question } : working.topics.find(item => item.id === topic_id);
  if (!topic) throw new TypeError("Choose an existing topic");
  if (typeof statement !== "string" || !statement.trim()) throw new TypeError("Enter a theory statement");
  if (typeof topic.question !== "string" || !topic.question.trim()) throw new TypeError("Enter a neutral topic question");
  return theoryAuthoringCommand(working, "create_theory", { topic: { id: topic.id, question: topic_id === null ? topic.question.trim() : topic.question },
    theory_id: "theory:local:" + sequence, statement: statement.trim() });
}
