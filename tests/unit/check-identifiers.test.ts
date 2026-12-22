import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupTempDirs, put, rand, SCRIPTS, tempDir } from "../fixtures/repo-tools/shims";

// Every planted value is assembled at run time, so this file holds no identifier-shaped literal.
const SCRIPT = join(SCRIPTS, "check-identifiers.mjs");
const guid = () => [rand(8), rand(4), rand(4), rand(4), rand(12)].join("-");
const mask = (v: string) => `${v.slice(0, 3)}…`;

interface Run {
  status: number | null;
  out: string;
  err: string;
}
function run(args: string[], cwd: string): Run {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    // keep git from walking up out of the temp dir into some enclosing repository
    env: { PATH: process.env.PATH ?? "", GIT_CEILING_DIRECTORIES: tmpdir() },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

function setup(files: Record<string, string | Buffer>, allowlist: unknown[] = []) {
  const root = tempDir("check-ident-");
  for (const [rel, content] of Object.entries(files)) put(root, rel, content);
  const allow = put(tempDir("check-ident-allow-"), "allow.json", JSON.stringify(allowlist));
  return { root, allow, scan: (extra: string[] = []) => run(["--root", root, "--allowlist", allow, ...extra], root) };
}

afterEach(cleanupTempDirs);

// One planted value per detected kind.
const KINDS: { kind: string; value: () => string; line: (v: string) => string }[] = [
  { kind: "guid", value: guid, line: (v) => `id: ${v}` },
  { kind: "email", value: () => `zz${rand(4)}` + "@" + `zz${rand(4)}.io`, line: (v) => `mail ${v} now` },
  { kind: "azure-host", value: () => `zz${rand(6)}` + ".openai." + "azure.com", line: (v) => `url: https://${v}/path` },
  { kind: "account-key", value: () => "Account" + "Key=", line: (v) => `conn;${v}abc` },
  { kind: "sas", value: () => "Shared" + "AccessSignature", line: (v) => `${v} token` },
  { kind: "sas", value: () => "si" + "g=", line: (v) => `?x=1&${v}abc` },
  { kind: "private-key", value: () => "-----BEGIN " + "RSA PRIVATE KEY", line: (v) => `${v}-----` },
  { kind: "path", value: () => "/ho" + "me/" + `zz${rand(4)}/`, line: (v) => `cd ${v}work` },
  { kind: "path", value: () => "C:" + "\\Us" + "ers\\" + `zz${rand(4)}\\`, line: (v) => `dir ${v}work` },
];

describe("check-identifiers: findings", () => {
  it.each(KINDS.map((k, i) => [`${k.kind} #${i}`, k] as const))("reports a %s, masked, exit 1", (_n, k) => {
    const value = k.value();
    const t = setup({ "notes.txt": `hello\n${k.line(value)}\n` });
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain(`notes.txt:2: ${k.kind}: ${mask(value)}`);
    expect(r.out).not.toContain(value);
    expect(r.out).toContain("1 finding in 1 files");
  });

  it.each(KINDS.map((k, i) => [`${k.kind} #${i}`, k] as const))(
    "does not report an allowlisted %s (exact match)",
    (_n, k) => {
      const value = k.value();
      const t = setup({ "notes.txt": k.line(value) }, [{ match: value, reason: "synthetic" }]);
      const r = t.scan();
      expect(r.status).toBe(0);
      expect(r.out).toContain("0 findings");
    },
  );

  it("an allowlisted regex entry covers the whole value (and only then)", () => {
    const stem = `zz${rand(5)}`;
    const t = setup({ "a.txt": `x ${stem}` + "@mail.io" + ` y ${stem}` + "@other.io" }, [
      { regex: `${stem}@mail\\.io`, reason: "r" },
    ]);
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain("1 finding ");
    expect(r.out).toContain(`a.txt:1: email: ${mask(stem + "@other.io")}`);
  });

  it("lists findings sorted by path then line, and counts them", () => {
    const a = guid(),
      b = guid(),
      c = guid();
    const t = setup({ "z.txt": `${a}\n`, "a.txt": `ok\n${b}\n${c}\n` });
    const r = t.scan();
    expect(r.status).toBe(1);
    const lines = r.out.trim().split("\n");
    expect(lines.slice(0, 3)).toEqual([
      `a.txt:2: guid: ${mask(b)}`,
      `a.txt:3: guid: ${mask(c)}`,
      `z.txt:1: guid: ${mask(a)}`,
    ]);
    expect(lines[3]).toBe("check-identifiers: 3 findings in 2 files");
  });

  it("a clean temp repo exits 0", () => {
    const t = setup({ "README.md": "# hello\nnothing to see here\n", "src/a.ts": "export const x = 1;\n" });
    const r = t.scan();
    expect(r.status).toBe(0);
    expect(r.out.trim()).toBe("check-identifiers: 0 findings in 2 files");
  });
});

describe("check-identifiers: file selection", () => {
  it("a directory without a git index falls back to the tree walk and still finds the value (no vacuous pass)", () => {
    const v = guid();
    const t = setup({ "deep/dir/file.txt": v });
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain(`deep/dir/file.txt:1: guid: ${mask(v)}`);
  });

  it("an empty git listing (git init, every file excluded via .git/info/exclude) falls back to the tree walk and finds the value", () => {
    const v = guid();
    const t = setup({ "walked.txt": `value ${v}\n` });
    const env = { PATH: process.env.PATH ?? "", GIT_CEILING_DIRECTORIES: tmpdir() };
    expect(spawnSync("git", ["init", "-q"], { cwd: t.root, env }).status).toBe(0);
    put(t.root, ".git/info/exclude", "*\n");
    // precondition: git really lists nothing
    expect(
      spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
        cwd: t.root,
        env,
        encoding: "utf8",
      }).stdout,
    ).toBe("");
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain(`walked.txt:1: guid: ${mask(v)}`);
  });

  it("the tree walk honours .gitignore and skips node_modules and .git", () => {
    const t = setup({
      ".gitignore": "build/\n*.secret\n",
      "build/out.txt": guid(),
      "x.secret": guid(),
      "node_modules/pkg/i.txt": guid(),
      ".git/config": guid(),
      "kept.txt": "fine",
    });
    const r = t.scan();
    expect(r.status).toBe(0);
    expect(r.out).toContain("0 findings in 2 files"); // .gitignore and kept.txt
  });

  it("an untracked, non-ignored file in a git repo is scanned (TP)", () => {
    const v = guid();
    const t = setup({ "tracked.txt": "clean\n" });
    const env = { PATH: process.env.PATH ?? "", GIT_CEILING_DIRECTORIES: tmpdir() };
    spawnSync("git", ["init", "-q"], { cwd: t.root, env });
    spawnSync("git", ["add", "tracked.txt"], { cwd: t.root, env });
    put(t.root, "untracked.txt", `value ${v}\n`);
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain(`untracked.txt:1: guid: ${mask(v)}`);
  });

  it("an ignored file in a git repo is not scanned", () => {
    const t = setup({ ".gitignore": "local.txt\n", "tracked.txt": "clean\n" });
    const env = { PATH: process.env.PATH ?? "", GIT_CEILING_DIRECTORIES: tmpdir() };
    spawnSync("git", ["init", "-q"], { cwd: t.root, env });
    spawnSync("git", ["add", "."], { cwd: t.root, env });
    put(t.root, "local.txt", guid());
    expect(t.scan().status).toBe(0);
  });

  it("skips binary files (a NUL byte in the first 8000 bytes)", () => {
    const t = setup({ "image.bin": Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(guid())]) });
    const r = t.scan();
    expect(r.status).toBe(0);
    expect(r.out).toContain("0 findings in 1 files");
  });

  it("skips the integrity and resolved lines of package-lock.json but not its other lines", () => {
    const host = `zz${rand(5)}` + ".blob.core." + "windows.net";
    const t = setup({
      "package-lock.json": `{\n  "resolved": "https://${host}/a.tgz",\n  "integrity": "sha512-${guid()}",\n  "note": "https://${host}/b"\n}\n`,
    });
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain("package-lock.json:4: azure-host");
    expect(r.out).not.toContain("package-lock.json:2:");
    expect(r.out).not.toContain("package-lock.json:3:");
  });

  it("skips the scanner's own config files by exact path only", () => {
    const v = guid();
    const t = setup({ "scripts/repo/identifier-allowlist.json": v, ".gitleaks.toml": v, "other/.gitleaks.toml": v });
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain("other/.gitleaks.toml:1: guid");
    expect(r.out).not.toContain("scripts/repo/identifier-allowlist.json:");
    expect(r.out).toContain("1 finding ");
  });
});

describe("check-identifiers: allowlist paths", () => {
  it("a path-scoped entry applies only to its paths", () => {
    const v = guid();
    const t = setup({ "docs/a.md": v, "src/a.md": v, "docs/deep/b.md": v }, [
      { match: v, paths: ["docs/*.md"], reason: "r" },
    ]);
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain("docs/deep/b.md:1: guid");
    expect(r.out).toContain("src/a.md:1: guid");
    expect(r.out).not.toContain("docs/a.md:1:");
    expect(r.out).toContain("2 findings");
  });

  it("** globs reach nested directories", () => {
    const v = guid();
    const t = setup({ "docs/x/y/z.md": v, "docs/top.md": v, "other/x.md": v }, [
      { match: v, paths: ["docs/**"], reason: "r" },
    ]);
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain("other/x.md:1: guid");
    expect(r.out).toContain("1 finding ");
  });

  it("an `any` entry covers every finding in its paths and nowhere else", () => {
    const t = setup({ "fixtures/a.txt": `${guid()} ${guid()}`, "src/b.txt": guid() }, [
      { any: true, paths: ["fixtures/**"], reason: "r" },
    ]);
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain("src/b.txt:1: guid");
    expect(r.out).not.toContain("fixtures/");
  });
});

describe("check-identifiers: hosts and placeholders", () => {
  const hostCase = (name: string, text: string, finding: boolean) =>
    it(`${finding ? "reports" : "ignores"} ${name}`, () => {
      const t = setup({ "h.txt": text });
      const r = t.scan();
      expect(r.status).toBe(finding ? 1 : 0);
      if (finding) expect(r.out).toContain("h.txt:1: azure-host");
    });

  hostCase("a ${TENANT}.ciamlogin.com host", "issuer: https://${TENANT}." + "ciamlogin.com/x", false);
  hostCase("a $acr.azurecr.io host", "image: $acr." + "azurecr.io/app", false);
  hostCase("a <placeholder> host", "url: https://<your-resource>." + "cognitiveservices." + "azure.com", false);
  hostCase("a real-looking cognitiveservices host", "url: https://abc." + "cognitiveservices." + "azure.com", true);
  hostCase("a bare .suffix", "suffix is ." + "azurewebsites.net here", false);
  hostCase("a host inside bold tags", `<b>zz${rand(5)}` + ".openai." + "azure.com</b>", true);
  hostCase("a host inside angle brackets", `<zz${rand(5)}` + ".blob.core." + "windows.net>", true);
  hostCase("a ${{ vars.NAME }}.azurewebsites.net host", "url: https://${{ vars.NAME }}." + "azurewebsites.net", false);
  hostCase(
    "a ${{ vars.NAME }}-func.azurewebsites.net host",
    "url: https://${{ vars.NAME }}-func." + "azurewebsites.net",
    false,
  );
  hostCase("a host after a single }", `}zz${rand(5)}` + ".openai." + "azure.com", true);
  hostCase("a host after }}", `}}zz${rand(5)}` + ".openai." + "azure.com", true);

  it("reports a GUID right next to an underscore (before and after)", () => {
    const a = guid(),
      b = guid();
    const t = setup({ "g.txt": `sub_${a}\n${b}_x\n` });
    const r = t.scan();
    expect(r.status).toBe(1);
    expect(r.out).toContain(`g.txt:1: guid: ${mask(a)}`);
    expect(r.out).toContain(`g.txt:2: guid: ${mask(b)}`);
  });

  it("does not report a GUID that is part of a longer hex run", () => {
    const t = setup({ "g.txt": `ab${guid()}\n${guid()}ab\n` });
    expect(t.scan().status).toBe(0);
  });
});

describe("check-identifiers: --assert-allowlist", () => {
  it("fails when an entry (match or regex) matches a line of the real-values file, naming the entry and masking the value", () => {
    const real = `zz${rand(6)}` + "@" + "realmail.org";
    const t = setup({}, [
      { match: "realmail.org", reason: "oops" },
      { regex: "unrelated\\d+", reason: "fine" },
    ]);
    const list = put(tempDir("check-ident-real-"), "real.txt", `other\n${real}\n`);
    const r = run(["--assert-allowlist", list, "--allowlist", t.allow], t.root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("allowlist entry 0 (match");
    expect(r.out).toContain(`matches a real value (${mask(real)})`);
    expect(r.out).not.toContain(real);
    expect(r.out).not.toContain("entry 1");
    expect(r.out).toContain("1 allowlist entry matches a real value");
  });

  it("matches a regex entry anywhere in a line", () => {
    const t = setup({}, [{ regex: "zzprefix[0-9]+", reason: "r" }]);
    const list = put(tempDir("check-ident-real-"), "real.txt", `see zzprefix${rand(3).replace(/[a-f]/g, "7")} here\n`);
    const r = run(["--assert-allowlist", list, "--allowlist", t.allow], t.root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("entry 0 (regex");
  });

  it("passes when no entry matches, and ignores `any` entries", () => {
    const t = setup({}, [
      { match: "harmless-value", reason: "r" },
      { any: true, paths: ["fixtures/**"], reason: "r" },
    ]);
    const list = put(tempDir("check-ident-real-"), "real.txt", `${guid()}\nsomething else\n`);
    const r = run(["--assert-allowlist", list, "--allowlist", t.allow], t.root);
    expect(r.status).toBe(0);
    expect(r.out).toContain("0 allowlist entries match a real value");
  });

  it("exits 2 when the real-values file does not exist", () => {
    const t = setup({});
    const r = run(["--assert-allowlist", join(t.root, "nope.txt"), "--allowlist", t.allow], t.root);
    expect(r.status).toBe(2);
    expect(r.err).toContain("no such file");
  });
});

describe("check-identifiers: usage and exit codes", () => {
  it("--help exits 0 and prints the usage", () => {
    const r = run(["--help"], tmpdir());
    expect(r.status).toBe(0);
    expect(r.out).toContain("Usage: node scripts/repo/check-identifiers.mjs");
    expect(r.out).toContain("Exit codes: 0 clean, 1 findings, 2 usage error.");
  });

  it("an unknown flag exits 2 with a message and the usage", () => {
    const r = run(["--bogus"], tmpdir());
    expect(r.status).toBe(2);
    expect(r.err).toContain("unknown argument --bogus");
    expect(r.err).toContain("Usage:");
  });

  it("a flag without a value exits 2", () => {
    const r = run(["--root"], tmpdir());
    expect(r.status).toBe(2);
    expect(r.err).toContain("--root needs a value");
  });

  it("a missing root exits 2", () => {
    const t = setup({});
    const r = run(["--root", join(t.root, "nope"), "--allowlist", t.allow], t.root);
    expect(r.status).toBe(2);
    expect(r.err).toContain("no such directory");
  });

  it.each([
    ["invalid JSON", "{not json"],
    ["not an array", "{}"],
    ["an entry without a reason", JSON.stringify([{ match: "x" }])],
    ["an entry with two forms", JSON.stringify([{ match: "x", regex: "y", reason: "r" }])],
    ["an `any` entry without paths", JSON.stringify([{ any: true, reason: "r" }])],
  ])("an unusable allowlist (%s) exits 2", (_n, body) => {
    const t = setup({ "a.txt": "x" });
    const bad = put(tempDir("check-ident-bad-"), "bad.json", body);
    const r = run(["--root", t.root, "--allowlist", bad], t.root);
    expect(r.status).toBe(2);
    expect(r.err).toContain("cannot read the allowlist");
  });
});
