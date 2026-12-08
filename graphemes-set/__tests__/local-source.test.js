import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parse } from "csv-parse/sync";
import test from "node:test";

import { fetchCharacters } from "../utils/fetchCharacters.js";
import { fetchLanguageMappings } from "../utils/fetchLanguageMappings.js";
import { getMissingCharacters } from "../utils/getMissingCharacters.js";
import { getSubdirectories } from "../utils/getSubdirectories.js";

// This tests that the local code path keeps working without network access.
test("local source loads alphabet data without the GitHub API", async (t) => {
  const localRoot = await mkdtemp(path.join(os.tmpdir(), "graphemes-set-"));
  t.after(() => rm(localRoot, { recursive: true, force: true }));

  const languageSlug = "sample-language";
  await mkdir(path.join(localRoot, languageSlug));
  await writeFile(
    path.join(localRoot, "firstvoices_sites_metadata_2025.csv"),
    "Slug,Language Name\nsample-language,Sample Language\n",
  );
  await writeFile(
    path.join(localRoot, languageSlug, "alphabet_ordering.csv"),
    "Character\ná\nb\n",
  );

  const sourceConfig = {
    source: "local-copy",
    githubToken: undefined,
    octokit: undefined,
    localRoot,
    repo: {
      owner: "First-Peoples-Cultural-Council",
      name: "unicode-resources",
      basePath: "orthography-resources",
      languagesMetadataFile: "firstvoices_sites_metadata_2025.csv",
    },
  };

  const subdirectories = await getSubdirectories(sourceConfig);
  const languageMappings = await fetchLanguageMappings(sourceConfig);
  const characters = await fetchCharacters(languageSlug, sourceConfig);
  const missingCharacters = getMissingCharacters(
    [
      {
        sourceFile: `${languageSlug}/alphabet_ordering.csv`,
        characters,
      },
    ],
    new Set(["á", "b"]),
  );

  assert.deepEqual(subdirectories, [languageSlug]);
  assert.equal(languageMappings[languageSlug], "Sample Language");
  assert.deepEqual(characters, ["á", "b"]);
  assert.deepEqual(missingCharacters, []);
});

test("generated full and unique lists include all variant-file characters", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "graphemes-set-output-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  await cp(path.join(packageRoot, "main.js"), path.join(root, "main.js"));
  await cp(path.join(packageRoot, "utils"), path.join(root, "utils"), {
    recursive: true,
  });
  await cp(
    path.join(packageRoot, "package.json"),
    path.join(root, "package.json"),
  );
  await symlink(
    path.join(packageRoot, "node_modules"),
    path.join(root, "node_modules"),
  );

  const input = path.join(root, "input", "orthography-resources");
  await mkdir(path.join(input, "first"), { recursive: true });
  await mkdir(path.join(input, "second"));
  await writeFile(
    path.join(input, "firstvoices_sites_metadata_2025.csv"),
    "Slug,Language Name\nfirst,First Language\nsecond,Second Language\n",
  );
  await writeFile(
    path.join(input, "first", "alphabet_ordering.csv"),
    "Character\na\nch\n",
  );
  await writeFile(
    path.join(input, "first", "character_variants.csv"),
    "Base Character,Variant\na,A\nch,Ch\norphan,Ǫ\nalone,\na,A\n",
  );
  await writeFile(
    path.join(input, "second", "alphabet_ordering.csv"),
    "Character\nA\nb\n",
  );
  const run = promisify(execFile);
  const output = path.join(root, "output", "local-copy");
  const readOutput = async (name) =>
    parse(await readFile(path.join(output, name), "utf8"), {
      columns: true,
      skip_empty_lines: true,
    });

  await run(
    process.execPath,
    ["main.js", "--source=local-copy", "--format=full"],
    { cwd: root },
  );
  const full = await readOutput("alphabet-output-full.csv");
  const byCharacter = new Map(full.map((row) => [row.Character, row]));
  assert.deepEqual([...byCharacter.keys()], [
    "A", "Ch", "a", "alone", "b", "ch", "orphan", "Ǫ",
  ]);
  assert.equal(byCharacter.get("A").Languages, "First Language,Second Language");
  assert.equal(byCharacter.get("Ǫ").Languages, "First Language");

  await run(
    process.execPath,
    ["main.js", "--source=local-copy", "--format=unique"],
    { cwd: root },
  );
  const unique = await readOutput("unique-characters-output.csv");
  const codePoints = new Set(unique.map((row) => row.Character));
  assert.deepEqual(codePoints, new Set(Array.from("AChabcelnoprǪ")));

  await run(
    process.execPath,
    ["main.js", "--source=local-copy", "--format=compact"],
    { cwd: root },
  );
  const compact = await readOutput("alphabet-output-compact.csv");
  assert.deepEqual(
    compact.map((row) => [row["Language Name"], row.Character, row["Character Variant"]]),
    [
      ["First Language", "a", "A"],
      ["First Language", "ch", "Ch"],
      ["Second Language", "A", ""],
      ["Second Language", "b", ""],
    ],
  );
});
