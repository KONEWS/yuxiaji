import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const query = `query LatestProduction($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    deployments(first: 2, environments: ["production"], orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { commitOid createdAt latestEnvironment ref { name prefix } state latestStatus { state } }
    }
  }
}`;

export function productionHistory(repository, run = execFileSync) {
  const [owner, name] = repository.split("/");
  const response = run("gh", ["api", "graphql", "-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name],
    { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] });
  const result = JSON.parse(response);
  if (result.errors?.length) throw new Error("Incomplete deployment history");
  const rows = result.data.repository.deployments.nodes;
  if (!Array.isArray(rows) || rows.some(row => !row)) throw new Error("Incomplete deployment history");
  return rows;
}

const sha = /^[0-9a-f]{40}$/;

// A green workflow can itself have skipped deployment. Require the most recent
// production deployment to be successful and unambiguous before skipping a push.
export function needsProduction({ event, repository, head }, readHistory = productionHistory, directory = process.cwd()) {
  if (event !== "push" || !sha.test(head)) return true;
  try {
    const [latest, previous] = readHistory(repository);
    if (!latest || latest.latestEnvironment !== "production" ||
        latest.ref?.prefix !== "refs/heads/" || latest.ref?.name !== "master" ||
        !["ACTIVE", "SUCCESS"].includes(latest.state) || latest.latestStatus?.state !== "SUCCESS" ||
        !Number.isFinite(Date.parse(latest.createdAt)) ||
        (previous && !(Date.parse(latest.createdAt) > Date.parse(previous.createdAt))) ||
        !sha.test(latest.commitOid)) return true;
    const git = args => execFileSync("git", args, { cwd: directory, stdio: "ignore", timeout: 20000 });
    git(["merge-base", "--is-ancestor", latest.commitOid, head]);
    git(["diff", "--quiet", "--no-ext-diff", latest.commitOid, head, "--", ".",
      ":(top,exclude,glob)docs/**", ":(top,exclude,glob)*.md"]);
    return false;
  } catch {
    // Missing history, non-ancestors, git errors and actual code changes all
    // require the normal deployment gates, never a docs-only exemption.
    return true;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const deploy = needsProduction({
    event: process.env.GITHUB_EVENT_NAME, repository: process.env.GITHUB_REPOSITORY, head: process.env.GITHUB_SHA,
  });
  console.log(deploy ? "Normal production checks required." : "Only documentation changed since successful production deployment.");
  appendFileSync(process.env.GITHUB_OUTPUT, "deploy=" + deploy + "\n");
}
