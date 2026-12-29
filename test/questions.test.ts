/// <reference types="vite/client" />
import { expect, test } from "vitest";
import { TOPICS } from "../src/worker/questions";

test.each(Object.entries(TOPICS))("%s is fit to play", (_, { questions }) => {
  // Two duels in a row must not repeat a question.
  expect(questions.length).toBeGreaterThanOrEqual(10);
  expect(new Set(questions.map(({ text }) => text)).size).toBe(questions.length);
  for (const { text, answer, wrong, note, source } of questions) {
    expect(new Set([answer, ...wrong]).size, text).toBe(4);
    expect(note, text).not.toBe("");
    if (source !== undefined) expect(source, text).toMatch(/^https:\/\//);
  }
});

test("every file in questions/ is a topic", () => {
  const files = Object.keys(import.meta.glob("../questions/*.json"));
  const ids = files.map((file) => file.replace(/^.*\/(.+)\.json$/, "$1"));
  expect(ids.sort()).toEqual(Object.keys(TOPICS).sort());
});
