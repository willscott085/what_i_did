// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";

const directory = ".github/workflows";

it.each(readdirSync(directory))("%s pins every action to a commit", (file) => {
  const workflow = readFileSync(`${directory}/${file}`, "utf-8");
  const unpinned = [...workflow.matchAll(/\buses:\s*(\S+)/g)]
    .map((match) => match[1])
    .filter((use) => !use.startsWith("./") && !/@[0-9a-f]{40}$/.test(use));

  expect(unpinned).toEqual([]);
});
