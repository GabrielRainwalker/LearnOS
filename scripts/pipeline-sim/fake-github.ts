/**
 * Fake GitHub REST API for the pipeline simulator. Implements only the endpoints scripts/ship.ts calls,
 * backed by a real bare git repository (pushes, compare, squash merge and ref deletion are real git).
 * CI is scripted per scenario.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type CiMode =
  | "pass" // runs created on demand, success on the 2nd poll
  | "fail-first" // the first commit checked fails, later commits pass
  | "cancelled" // completed/cancelled until re-run, then success
  | "stuck" // queued forever until cancel + re-run, then success
  | "missing"; // no workflow run is ever created (workflow disabled)

interface Pr {
  number: number;
  title: string;
  head: string;
  base: string;
  body: string;
  state: "open" | "closed";
  merged_at: string | null;
  merge_commit_sha: string | null;
  labels: string[];
  updated_at: string;
  lastHeadSha: string;
  dirty: boolean;
}

interface Ci {
  runId: number;
  checkIds: Record<string, number>;
  polls: number;
  status: "queued" | "in_progress" | "completed";
  conclusion: string | null;
  fail: boolean;
}

export class FakeGitHub {
  ci: CiMode = "pass";
  checksForbidden = false;
  /** Polls of a run before it completes. */
  ciPolls = 2;
  /** Scenario hook, called for every authenticated request before it is handled. */
  onRequest: ((method: string, path: string) => void) | null = null;
  readonly calls: string[] = [];
  readonly prs: Pr[] = [];
  private readonly runs = new Map<string, Ci>();
  private nextId = 1000;
  private failedOnce = false;
  private server = createServer((req, res) => void this.handle(req, res));
  port = 0;

  readonly bare: string;
  readonly slug: string;
  readonly required: string[];
  private readonly gitEnv: NodeJS.ProcessEnv;

  constructor(bare: string, slug: string, required: string[], gitEnv: NodeJS.ProcessEnv) {
    this.bare = bare;
    this.slug = slug;
    this.required = required;
    this.gitEnv = gitEnv;
  }

  async start(): Promise<number> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", () => r()));
    this.port = (this.server.address() as { port: number }).port;
    return this.port;
  }

  stop(): Promise<void> {
    return new Promise((r) => this.server.close(() => r()));
  }

  git(args: string[], cwd = this.bare): { code: number; out: string } {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env: this.gitEnv });
    return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
  }

  sha(ref: string): string {
    return this.git(["rev-parse", "--verify", "-q", ref]).out;
  }

  // ---- world actions for scenarios ----------------------------------------

  /** Commit files onto a branch of the bare repo, like a human push. */
  commit(branch: string, files: Record<string, string>, message: string): string {
    const dir = mkdtempSync(join(tmpdir(), "fgh-"));
    try {
      this.git(["clone", "-q", "-b", branch, this.bare, dir], tmpdir());
      for (const [path, content] of Object.entries(files)) {
        spawnSync("bash", [
          "-c",
          `mkdir -p "$(dirname "$1")" && printf '%s' "$2" > "$1"`,
          "_",
          join(dir, path),
          content,
        ]);
      }
      this.git(["add", "-A"], dir);
      this.git(["commit", "-q", "-m", message], dir);
      const r = this.git(["push", "-q", "origin", `HEAD:refs/heads/${branch}`], dir);
      if (r.code !== 0) throw new Error(r.out);
      return this.git(["rev-parse", "HEAD"], dir).out;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  openPrFor(head: string): Pr | undefined {
    return this.prs.find((p) => p.head === head && p.state === "open");
  }

  // ---- HTTP ----------------------------------------------------------------

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://x");
    const method = req.method ?? "GET";
    let body: any = null;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (chunks.length) body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    this.calls.push(`${method} ${url.pathname}${url.search}`);
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.headers.authorization !== "Bearer sim-token-not-a-secret") return send(401, { message: "Bad credentials" });
    const prefix = `/repos/${this.slug}`;
    if (!url.pathname.startsWith(prefix)) return send(404, { message: "Not Found" });
    const path = url.pathname.slice(prefix.length);
    let m: RegExpMatchArray | null;
    this.onRequest?.(method, path);

    if (method === "GET" && path === "/pulls") {
      const head = (url.searchParams.get("head") ?? "").split(":")[1] ?? "";
      return send(
        200,
        this.prs.filter((p) => p.head === head).map((p) => this.prJson(p)),
      );
    }
    if (method === "POST" && path === "/pulls") {
      if (this.openPrFor(body.head)) return send(422, { message: "A pull request already exists" });
      const sha = this.sha(`refs/heads/${body.head}`);
      if (!sha) return send(422, { message: "head does not exist" });
      const pr: Pr = {
        number: this.prs.length + 1,
        title: body.title,
        head: body.head,
        base: body.base,
        body: body.body,
        state: "open",
        merged_at: null,
        merge_commit_sha: null,
        labels: [],
        updated_at: new Date().toISOString(),
        lastHeadSha: sha,
        dirty: false,
      };
      this.prs.push(pr);
      return send(201, this.prJson(pr));
    }
    m = path.match(/^\/pulls\/(\d+)$/);
    if (m) {
      const pr = this.prs[Number(m[1]) - 1];
      if (!pr) return send(404, { message: "Not Found" });
      if (method === "PATCH") {
        if (body.body !== undefined) pr.body = body.body;
        if (body.state) pr.state = body.state;
        pr.updated_at = new Date().toISOString();
      }
      return send(200, this.prJson(pr));
    }
    if (method === "PUT") {
      m = path.match(/^\/pulls\/(\d+)\/merge$/);
      if (m) return this.merge(Number(m[1]), body, send);
    }
    if (method === "GET") {
      m = path.match(/^\/compare\/([^.]+)\.\.\.(\w+)$/);
      if (m) {
        const behind = Number(this.git(["rev-list", "--count", `${m[2]}..refs/heads/${m[1]}`]).out || "0");
        return send(200, {
          behind_by: behind,
          ahead_by: Number(this.git(["rev-list", "--count", `refs/heads/${m[1]}..${m[2]}`]).out || "0"),
        });
      }
      m = path.match(/^\/commits\/(\w+)\/check-runs$/);
      if (m) {
        if (this.checksForbidden) return send(403, { message: "Resource not accessible by personal access token" });
        const ci = this.poll(m[1]!);
        return send(200, { check_runs: ci ? this.required.map((name) => this.checkJson(ci, name)) : [] });
      }
    }
    if (method === "GET" && path === "/actions/runs") {
      const sha = url.searchParams.get("head_sha") ?? "";
      const ci = this.ensureRun(sha);
      return send(200, {
        workflow_runs: ci
          ? [
              {
                id: ci.runId,
                status: ci.status,
                conclusion: ci.conclusion,
                created_at: new Date().toISOString(),
                head_sha: sha,
              },
            ]
          : [],
      });
    }
    m = path.match(/^\/actions\/runs\/(\d+)(\/(jobs|cancel|force-cancel|rerun))?$/);
    if (m) {
      const entry = [...this.runs.entries()].find(([, c]) => c.runId === Number(m![1]));
      if (!entry) return send(404, { message: "Not Found" });
      const [sha, ci] = entry;
      const action = m[3];
      if (!action) return send(200, { id: ci.runId, status: ci.status, conclusion: ci.conclusion });
      if (action === "jobs") {
        this.poll(sha);
        return send(200, { jobs: this.required.map((name) => ({ ...this.checkJson(ci, name), steps: [] })) });
      }
      if (action === "cancel" || action === "force-cancel") {
        ci.status = "completed";
        ci.conclusion = "cancelled";
        return send(202, {});
      }
      if (action === "rerun") {
        if (ci.status !== "completed") return send(403, { message: "This workflow is already running" });
        ci.runId = this.nextId++;
        for (const name of this.required) ci.checkIds[name] = this.nextId++;
        ci.status = "queued";
        ci.conclusion = null;
        ci.polls = 0;
        ci.fail = false;
        (ci as Ci & { rerun?: boolean }).rerun = true;
        return send(201, {});
      }
    }
    if (method === "DELETE") {
      m = path.match(/^\/git\/refs\/heads\/(.+)$/);
      if (m) {
        this.git(["update-ref", "-d", `refs/heads/${decodeURIComponent(m[1]!)}`]);
        return send(204, {});
      }
    }
    return send(404, { message: `fake GitHub: unhandled ${method} ${path}` });
  }

  private prJson(p: Pr) {
    const live = this.sha(`refs/heads/${p.head}`);
    if (live && !p.merged_at) p.lastHeadSha = live;
    return {
      number: p.number,
      title: p.title,
      state: p.state,
      merged_at: p.merged_at,
      merge_commit_sha: p.merge_commit_sha,
      html_url: `https://github.com/${this.slug}/pull/${p.number}`,
      updated_at: p.updated_at,
      head: { ref: p.head, sha: p.lastHeadSha },
      base: { ref: p.base },
      labels: p.labels.map((name) => ({ name })),
      mergeable_state: p.dirty ? "dirty" : "clean",
    };
  }

  private ensureRun(sha: string): Ci | null {
    if (!sha || this.ci === "missing") return null;
    let ci = this.runs.get(sha);
    if (!ci) {
      const fail = this.ci === "fail-first" && !this.failedOnce;
      if (fail) this.failedOnce = true;
      ci = {
        runId: this.nextId++,
        checkIds: Object.fromEntries(this.required.map((n) => [n, this.nextId++])),
        polls: 0,
        status: "queued",
        conclusion: null,
        fail,
      };
      if (this.ci === "cancelled") {
        ci.status = "completed";
        ci.conclusion = "cancelled";
      }
      this.runs.set(sha, ci);
    }
    return ci;
  }

  private poll(sha: string): Ci | null {
    const ci = this.ensureRun(sha);
    if (!ci) return null;
    ci.polls++;
    const rerun = Boolean((ci as Ci & { rerun?: boolean }).rerun);
    const stuck = this.ci === "stuck" && !rerun;
    if (ci.conclusion === "cancelled" && !rerun) return ci;
    if (stuck) {
      ci.status = "queued";
      return ci;
    }
    if (ci.status !== "completed" && ci.polls >= this.ciPolls) {
      ci.status = "completed";
      ci.conclusion = ci.fail ? "failure" : "success";
    } else if (ci.status === "queued" && ci.polls >= 1) ci.status = "in_progress";
    return ci;
  }

  private checkJson(ci: Ci, name: string) {
    // fail-first fails only the first required check (the test job), never the secrets scan.
    const conclusion = ci.conclusion === "failure" && name !== this.required[0] ? "success" : ci.conclusion;
    return {
      id: ci.checkIds[name],
      name,
      status: ci.status,
      conclusion,
      started_at: new Date().toISOString(),
      html_url: `https://github.com/${this.slug}/runs/${ci.checkIds[name]}`,
    };
  }

  private merge(n: number, body: any, send: (s: number, d: unknown) => void): void {
    const pr = this.prs[n - 1];
    if (pr?.state !== "open") {
      send(405, { message: "Pull Request is not mergeable" });
      return;
    }
    const head = this.sha(`refs/heads/${pr.head}`);
    if (body?.sha && body.sha !== head) {
      send(409, { message: "Head branch was modified. Review and try the merge again." });
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "fgh-merge-"));
    try {
      this.git(["clone", "-q", "-b", pr.base, this.bare, dir], tmpdir());
      const sq = this.git(["merge", "--squash", `origin/${pr.head}`], dir);
      if (sq.code !== 0) {
        pr.dirty = true;
        send(405, { message: "Pull Request is not mergeable" });
        return;
      }
      // GitHub's default squash title is the PR title only when the PR has several commits; with a
      // single commit it is that commit's message. The fake mimics that so B-05 is observable.
      const single = this.git(["rev-list", "--count", `origin/${pr.base}..origin/${pr.head}`], dir).out === "1";
      const fallback = single ? this.git(["log", "-1", "--format=%s", `origin/${pr.head}`], dir).out : pr.title;
      this.git(["commit", "-q", "-m", String(body?.commit_title ?? `${fallback} (#${n})`)], dir);
      const p = this.git(["push", "-q", "origin", `HEAD:refs/heads/${pr.base}`], dir);
      if (p.code !== 0) {
        send(405, { message: p.out });
        return;
      }
      const sha = this.git(["rev-parse", "HEAD"], dir).out;
      pr.state = "closed";
      pr.merged_at = new Date().toISOString();
      pr.merge_commit_sha = sha;
      send(200, { merged: true, sha, message: "Pull Request successfully merged" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
