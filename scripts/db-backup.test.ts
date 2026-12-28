// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = resolve("scripts/db-backup.sh");

let bin: string;
let backups: string;

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "pg-stub-"));
  backups = mkdtempSync(join(tmpdir(), "backups-"));
});

afterEach(() => {
  rmSync(bin, { recursive: true, force: true });
  rmSync(backups, { recursive: true, force: true });
});

/** Runs the backup against a pg_dump that writes `dumped`, then exits `status`. */
function backup(status: number) {
  writeFileSync(
    join(bin, "pg_dump"),
    `#!/bin/sh
for arg in "$@"; do
  case "$arg" in --file=*) printf dumped > "\${arg#--file=}" ;; esac
done
exit ${status}
`,
    { mode: 0o755 },
  );

  return spawnSync("sh", [script, join(backups, "db.dump")], {
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      DATABASE_URL: "postgres://localhost/test",
    },
  });
}

describe("db-backup.sh", () => {
  it("writes the dump to the requested file", () => {
    expect(backup(0).status).toBe(0);

    expect(readdirSync(backups)).toEqual(["db.dump"]);
    expect(readFileSync(join(backups, "db.dump"), "utf8")).toBe("dumped");
  });

  it("fails and leaves no file when pg_dump fails part way", () => {
    expect(backup(1).status).not.toBe(0);

    expect(readdirSync(backups)).toEqual([]);
  });

  it("refuses to overwrite an existing backup", () => {
    writeFileSync(join(backups, "db.dump"), "earlier");

    expect(backup(0).status).not.toBe(0);

    expect(readFileSync(join(backups, "db.dump"), "utf8")).toBe("earlier");
  });
});
