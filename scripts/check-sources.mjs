/**
 * Opens the source of every question that has one and reports the questions the page no longer
 * backs up: a short answer that is not on the page, or a number from the note that is not on it.
 * Needs the network. Wikipedia is read through its API, one page a second.
 *
 *   node scripts/check-sources.mjs
 */
import { readdir, readFile } from "node:fs/promises";

const USER_AGENT = "quiz-battle-source-check/1.0 (https://github.com/ka1nyy/quiz-battle)";
const PAUSE = 1_000;
const pages = new Map();

const normalize = (text) => text.normalize("NFKC").toLowerCase().replaceAll("\u00a0", " ");

/** A site that refuses or asks to slow down gets no more requests from this run. */
class Refused extends Error {}

async function download(url) {
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (response.status === 403 || response.status === 429) {
    throw new Refused(`HTTP ${response.status} for ${url}, stopping here`);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.text();
}

async function readSource(source) {
  if (pages.has(source)) return pages.get(source);
  await new Promise((resolve) => setTimeout(resolve, PAUSE));
  let text;
  if (source.includes("wikipedia.org/wiki/")) {
    const title = decodeURIComponent(source.split("/wiki/")[1]);
    const api = new URL("https://en.wikipedia.org/w/api.php");
    const query = { action: "query", prop: "extracts", explaintext: "1", redirects: "1" };
    for (const [key, value] of Object.entries({ ...query, format: "json", titles: title })) {
      api.searchParams.set(key, value);
    }
    const page = Object.values(JSON.parse(await download(api)).query.pages)[0];
    if (page.missing !== undefined) throw new Error(`no such page: ${source}`);
    text = page.extract;
  } else if (source.includes("rfc-editor.org")) {
    text = await download(`${source}.txt`);
  } else {
    text = (await download(source)).replace(/<[^>]+>/g, " ");
  }
  pages.set(source, normalize(text));
  return pages.get(source);
}

/** Longer answers are phrases written for the quiz, and the page says the same in other words. */
function missingFromAnswer(answer, page) {
  const words = normalize(answer)
    .replace(/^(the|a|an) /, "")
    .replace(/'s\b/g, "")
    .split(/[^\p{L}\p{N}.%-]+/u)
    .filter((word) => word.length > 2);
  return words.length <= 3 ? words.filter((word) => !page.includes(word)) : [];
}

const missingNumbers = (note, page) =>
  (note.match(/\d[\d,.]*\d|\d/g) ?? []).filter((number) => !page.includes(number));

let doubtful = 0;
let checked = 0;
const folder = new URL("../questions/", import.meta.url);
files: for (const file of (await readdir(folder)).filter((name) => name.endsWith(".json"))) {
  const { questions } = JSON.parse(await readFile(new URL(file, folder), "utf8"));
  for (const { text, answer, note, source } of questions) {
    if (!source) continue;
    checked += 1;
    try {
      const page = await readSource(source);
      const missing = [...missingFromAnswer(answer, page), ...missingNumbers(note, page)];
      if (missing.length === 0) continue;
      doubtful += 1;
      console.log(`${file}: "${text}" – not on the page: ${missing.join(", ")} (${source})`);
    } catch (error) {
      doubtful += 1;
      console.log(`${file}: "${text}" – ${error.message}`);
      if (error instanceof Refused) break files;
    }
  }
}
console.log(`${checked} questions with a source, ${doubtful} to look at by hand`);
process.exitCode = doubtful > 0 ? 1 : 0;
