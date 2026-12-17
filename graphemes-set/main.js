import fs from "node:fs";
import anyAscii from "any-ascii";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { escapeCsvValue } from "./utils/escapeCsvValue.js";
import { getGithubSourceConfig } from "./utils/getGithubSourceConfig.js";
import { getLocalSourceConfig } from "./utils/getLocalSourceConfig.js";
import { fetchCharacters } from "./utils/fetchCharacters.js";
import { fetchCharacterVariants } from "./utils/fetchCharacterVariants.js";
import { fetchConfusableCharacters } from "./utils/fetchConfusableCharacters.js";
import { fetchLanguageMappings } from "./utils/fetchLanguageMappings.js";
import { getCompactAlphabetRows } from "./utils/getCompactAlphabetRows.js";
import { getSubdirectories } from "./utils/getSubdirectories.js";
import { getUniqueCharacterRows } from "./utils/getUniqueCharacterRows.js";
import { getUnicodeCodePoints } from "./utils/getUnicodeCodePoints.js";
import { getUnicodeEscapes } from "./utils/getUnicodeEscapes.js";

const argv = yargs(hideBin(process.argv))
  .option("source", {
    choices: ["live-github", "local-copy"],
    default: "live-github",
    describe: "Where to read the FirstVoices dataset from",
    type: "string",
  })
  .parse();
const format = argv.format ?? "full";
const isCompact = format === "compact";
const isUnique = format === "unique";
const sourceConfig =
  argv.source === "local-copy"
    ? getLocalSourceConfig()
    : getGithubSourceConfig();
const OUTPUT_DIR = `output/${sourceConfig.source}`;
const ALPHABET_OUTPUT_FILE = isCompact
  ? "alphabet-output-compact.csv"
  : isUnique
    ? "unique-characters-output.csv"
    : "alphabet-output-full.csv";
const ALPHABET_OUTPUT_PATH = `${OUTPUT_DIR}/${ALPHABET_OUTPUT_FILE}`;
const CONFUSABLES_OUTPUT_FILE = "confusables-output.csv";
const CONFUSABLES_OUTPUT_PATH = `${OUTPUT_DIR}/${CONFUSABLES_OUTPUT_FILE}`;
const githubToken = sourceConfig.githubToken;

async function main() {
  if (sourceConfig.source === "live-github" && !githubToken) {
    console.warn(
      "No GITHUB_TOKEN found. Requests are unauthenticated and more likely to hit rate limits.",
    );
  }

  const subdirs = await getSubdirectories(sourceConfig);
  const languageMappings = await fetchLanguageMappings(sourceConfig);
  const characterMap = new Map();
  const confusableMap = new Map();
  const compactAlphabetRows = [];
  const compactRowKeys = new Set();

  // Compare two strings by lexicographic order of their Unicode code points.
  const compareByUnicodeOrder = (a, b) => {
    const aPoints = Array.from(a, (char) => char.codePointAt(0));
    const bPoints = Array.from(b, (char) => char.codePointAt(0));
    const minLength = Math.min(aPoints.length, bPoints.length);

    for (let i = 0; i < minLength; i += 1) {
      if (aPoints[i] !== bPoints[i]) {
        return aPoints[i] - bPoints[i];
      }
    }

    return aPoints.length - bPoints.length;
  };

  const languageDirectories = subdirs
    .map((subdir) => ({
      subdir,
      languageName: languageMappings[subdir] || subdir,
    }))
    .sort(
      (a, b) =>
        a.languageName.localeCompare(b.languageName) ||
        a.subdir.localeCompare(b.subdir),
    );

  for (const { subdir, languageName } of languageDirectories) {
    const characters = await fetchCharacters(subdir, sourceConfig);
    const variantsByCharacter = await fetchCharacterVariants(
      subdir,
      sourceConfig,
    );
    const confusableCharacters = isUnique
      ? []
      : await fetchConfusableCharacters(subdir, sourceConfig);

    const canonicalCharacters = isCompact
      ? characters
      : [
          ...characters,
          ...variantsByCharacter.keys(),
          ...Array.from(variantsByCharacter.values()).flat(),
        ];

    canonicalCharacters.forEach((char) => {
      /**
       * @type {string} Normalized form D (NFD) of the character.
       */
      const nfd = char.normalize("NFD");
      /**
       * @type {string} Normalized form C (NFC) of the character.
       */
      const nfc = char.normalize("NFC");
      const key = char;

      // If the character doesn't already exist in the map, add it.
      // This will use whatever normalization form comes in the source CSV as a
      // key in the map.
      if (!characterMap.has(key)) {
        characterMap.set(key, {
          Character: char,
          NFD: nfd,
          NFC: nfc,
          // Unicode escapes look like `\u006B\u0331`.
          "NFD Escaped": getUnicodeEscapes(nfd),
          "NFC Escaped": getUnicodeEscapes(nfc),
          // Unicode code points look like `U+006B U+0331` (space-separated).
          "NFD Code Points": getUnicodeCodePoints(nfd),
          "NFC Code Points": getUnicodeCodePoints(nfc),
          // `Languages` is a Set, and for each occurrence of the character, we
          // will add the language where it was found to the Set.
          // Multiple websites can exist for a given language, so by keeping
          // track of the language only, we are stripping the language site slug
          // (sub-directory name) from our output.
          Languages: new Set(),
        });
      }

      // This sits outside of the `if` block above because we always want to add
      // a new language occurrence when we find it.
      // Note that the fact that we are using a Set ensures uniqueness, and
      // duplicates won't be added.
      characterMap.get(key).Languages.add(languageName);
    });

    confusableCharacters.forEach(({ confusable, canonicalCharacter }) => {
      const key = `${confusable}\u0000${canonicalCharacter}`;

      if (!confusableMap.has(key)) {
        confusableMap.set(key, {
          Confusable: confusable,
          "Canonical Character": canonicalCharacter,
          Languages: new Set(),
        });
      }

      confusableMap.get(key).Languages.add(languageName);
    });

    if (isCompact) {
      const rows = getCompactAlphabetRows(
        languageName,
        characters,
        variantsByCharacter,
      );

      rows.forEach((values) => {
        const key = JSON.stringify(values);
        if (compactRowKeys.has(key)) return;

        compactRowKeys.add(key);
        compactAlphabetRows.push(values.map(escapeCsvValue));
      });

      continue;
    }
  }

  const alphabetColumns = isCompact
    ? [
        "Language Name",
        "Character",
        "Unicode Hex",
        "Character Variant",
        "Character Variant Unicode Hex",
      ]
    : isUnique
        ? ["Character", "Unicode hex"]
      : [
          "Character",
          "NFD",
          "NFC",
          "NFD Escaped",
          "NFC Escaped",
          "NFD Code Points",
          "NFC Code Points",
          "AnyAscii",
          "Languages",
        ];

  const sortedCharacters = Array.from(characterMap.values()).sort((a, b) =>
    compareByUnicodeOrder(a.Character, b.Character),
  );

  // This is the header row for the alphabet CSV.
  const alphabetResults = [alphabetColumns];

  if (isCompact) {
    alphabetResults.push(...compactAlphabetRows);
  } else if (isUnique) {
    alphabetResults.push(...getUniqueCharacterRows(sortedCharacters));
  } else {
    // For each character in the map, we will add a row to the CSV, and each
    // column will be escaped by `escapeCsvValue()`.
    sortedCharacters.forEach(
      ({
        Character,
        NFD,
        NFC,
        "NFD Escaped": NFDUnicode,
        "NFC Escaped": NFCUnicode,
        "NFD Code Points": NFDCodePoints,
        "NFC Code Points": NFCCodePoints,
        Languages,
      }) => {
        const sortedLanguages = Array.from(Languages).sort((a, b) =>
          a.localeCompare(b),
        );

        const row = [
          escapeCsvValue(Character),
          escapeCsvValue(NFD),
          escapeCsvValue(NFC),
          escapeCsvValue(NFDUnicode),
          escapeCsvValue(NFCUnicode),
          escapeCsvValue(NFDCodePoints),
          escapeCsvValue(NFCCodePoints),
          escapeCsvValue(anyAscii(Character)),
          escapeCsvValue(sortedLanguages.join(",")),
        ];

        alphabetResults.push(row);
      },
    );
  }

  const confusablesColumns = ["Confusable", "Canonical Character", "Languages"];
  const sortedConfusables = Array.from(confusableMap.values()).sort((a, b) => {
    const confusableCompare = compareByUnicodeOrder(a.Confusable, b.Confusable);

    if (confusableCompare !== 0) {
      return confusableCompare;
    }

    return compareByUnicodeOrder(
      a["Canonical Character"],
      b["Canonical Character"],
    );
  });

  const confusablesResults = [confusablesColumns];

  sortedConfusables.forEach(
    ({ Confusable, "Canonical Character": CanonicalCharacter, Languages }) => {
      const sortedLanguages = Array.from(Languages).sort((a, b) =>
        a.localeCompare(b),
      );

      const row = [
        escapeCsvValue(Confusable),
        escapeCsvValue(CanonicalCharacter),
        escapeCsvValue(sortedLanguages.join(",")),
      ];

      confusablesResults.push(row);
    },
  );

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  fs.writeFileSync(
    ALPHABET_OUTPUT_PATH,
    `${alphabetResults.map((row) => row.join(",")).join("\n")}\n`,
  );
  if (!isUnique) {
    fs.writeFileSync(
      CONFUSABLES_OUTPUT_PATH,
      `${confusablesResults.map((row) => row.join(",")).join("\n")}\n`,
    );
  }

  console.log(
    `${isUnique ? "Unique character" : "Alphabet"} CSV output written to ${ALPHABET_OUTPUT_PATH}`,
  );
  if (!isUnique) {
    console.log(`Confusables CSV output written to ${CONFUSABLES_OUTPUT_PATH}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
