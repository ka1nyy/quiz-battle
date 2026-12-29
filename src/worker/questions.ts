import animals from "../../questions/animals.json";
import elements from "../../questions/elements.json";
import geography from "../../questions/geography.json";
import inventions from "../../questions/inventions.json";
import kazakhstan from "../../questions/kazakhstan.json";
import numbers from "../../questions/numbers.json";
import space from "../../questions/space.json";
import web from "../../questions/web.json";
import type { Question } from "./duel";

interface Topic {
  title: string;
  description: string;
  questions: {
    text: string;
    answer: string;
    wrong: string[];
    /** Shown after the round: why the answer is right. */
    note: string;
    source?: string;
  }[];
}

export const TOPICS: Record<string, Topic> = {
  space,
  geography,
  kazakhstan,
  animals,
  elements,
  inventions,
  numbers,
  web,
};

export const topicList = () =>
  Object.entries(TOPICS).map(([id, { title, description, questions }]) => ({
    id,
    title,
    description,
    questions: questions.length,
  }));

export const isTopic = (id: unknown): id is string =>
  typeof id === "string" && Object.hasOwn(TOPICS, id);

/** Questions in `avoid` come back only when the topic has nothing else left. */
export function pickQuestions(topicId: string, count: number, avoid: string[]) {
  const topic = TOPICS[topicId];
  if (!topic) throw new Error(`unknown topic "${topicId}"`);
  const fresh = topic.questions.filter(({ text }) => !avoid.includes(text));
  const seen = topic.questions.filter(({ text }) => avoid.includes(text));
  const questions = [...shuffle(fresh), ...shuffle(seen)].slice(0, count).map((each): Question => {
    const options = shuffle([each.answer, ...each.wrong]);
    return {
      text: each.text,
      options,
      correct: options.indexOf(each.answer),
      note: each.note,
      source: each.source ?? null,
    };
  });
  return { topic: { id: topicId, title: topic.title }, questions };
}

function shuffle<T>(items: T[]): T[] {
  return items
    .map((item) => ({ item, order: Math.random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ item }) => item);
}
