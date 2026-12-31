import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export async function createGitFixture(t) {
  const cwd = await mkdtemp(path.join(tmpdir(), "reader-git-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  // Keep the caller's repository, templates and personal ignore rules out of the fixture.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = path.join(cwd, "empty-config");
  await writeFile(env.GIT_CONFIG_GLOBAL, "");
  const git = (...args) => execFileSync(
    "git", ["-c", "core.excludesFile=" + env.GIT_CONFIG_GLOBAL, ...args],
    { cwd, env, encoding: "utf8", windowsHide: true },
  );
  git("init", "--quiet", "--template=");
  return { cwd, env, git };
}
