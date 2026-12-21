import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export function checkReleaseSource(directory, ci = process.env) {
  const git = (...args) => execFileSync("git", args, {
    cwd: directory, encoding: "utf8", windowsHide: true, timeout: 30000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (realpathSync(directory) !== realpathSync(git("rev-parse", "--show-toplevel"))) {
    throw new Error("请从当前 Git 工作区根目录发布");
  }
  const head = git("rev-parse", "HEAD");
  if (ci.GITHUB_ACTIONS === "true") {
    // The deploy job has already queried GitHub with its read-only token.
    if (ci.GITHUB_REF !== "refs/heads/master" || ci.GITHUB_SHA !== head || ci.VERIFIED_MASTER !== head) {
      throw new Error("GitHub Actions 未核实当前 master 版本");
    }
    return head;
  }
  const upstream = git("ls-remote", "--exit-code", "origin", "refs/heads/master").split(/\s/)[0];
  if (!/^[a-f0-9]{40}$/.test(upstream)) throw new Error("无法确认 origin/master");
  try {
    git("merge-base", "--is-ancestor", upstream, head);
  } catch {
    throw new Error("发布已停止，当前提交 " + head.slice(0, 10) + " 未包含线上分支 master 的 " + upstream.slice(0, 10));
  }
  return head;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const head = checkReleaseSource(resolve(here, ".."));
    console.log("Verified release ancestry for " + head.slice(0, 12));
  } catch (error) {
    console.error(error?.cmd ? "无法核对发布来源，请检查 Git 连接和本地分支" : error.message);
    process.exitCode = 1;
  }
}
