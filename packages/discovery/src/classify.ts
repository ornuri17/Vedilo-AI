// Classification without a model (decision 0040, 1): code filters the pattern entries by their
// metadata, scores each against the view's facts and either names one pattern with a confidence
// or asks the person. Nothing is guessed: below the threshold, or with two patterns within the
// margin, the answer is a question (acceptance 4 of #68). Questions name pattern ids and scores
// only, never page text.

import type { PatternEntry, PatternSignal } from "@ally-ai/kb";
import type { ViewFacts } from "./facts.ts";

/** The confidence a pattern needs before discovery names it without asking. */
export const CONFIDENCE_THRESHOLD = 0.7;
/** Two patterns whose confidences are this close or closer can't be told apart, so the person picks. */
export const CONFIDENCE_MARGIN = 0.1;

export interface PatternScore {
  pattern: string;
  /** In [0, 1], to three decimals: the held signals' weights over the entry's positive weights. */
  confidence: number;
  /** The entry's signals that hold on the view, positive and negative. */
  held: PatternSignal[];
}

/**
 * Why discovery asks: the view has no form fields (v1 classifies form views only, #68 scope),
 * no pattern reaches the threshold, or the best two are within the margin.
 */
export type QuestionReason = "not-a-form" | "no-match" | "ambiguous";

export type Classification =
  | { kind: "classification"; pattern: string; confidence: number; scores: PatternScore[] }
  | { kind: "question"; reason: QuestionReason; question: string; candidates: PatternScore[]; scores: PatternScore[] };

export interface ClassifyOptions {
  /** Keep only entries that apply to one of these kinds of view, such as a kind the person named. */
  appliesTo?: readonly string[];
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const shown = (confidence: number) => confidence.toFixed(2);

export function signalHolds(facts: ViewFacts, signal: PatternSignal): boolean {
  if ("fact" in signal) return facts.has[signal.fact];
  if ("purpose" in signal) return facts.purposes.includes(signal.purpose);
  const { min = 0, max = Number.POSITIVE_INFINITY } = signal.fields;
  return facts.fields.length >= min && facts.fields.length <= max;
}

/**
 * An entry's confidence: the sum of the weights of the signals that hold, over the sum of its
 * positive weights, clamped to [0, 1]. Every positive signal holding and no negative one gives 1;
 * a negative signal that holds takes its weight off.
 */
export function scorePattern(facts: ViewFacts, entry: PatternEntry): PatternScore {
  const held = entry.signals.filter((signal) => signalHolds(facts, signal));
  const possible = entry.signals.reduce((sum, signal) => sum + Math.max(signal.weight, 0), 0);
  const total = held.reduce((sum, signal) => sum + signal.weight, 0);
  const confidence = possible > 0 ? round(Math.min(1, Math.max(0, total / possible))) : 0;
  return { pattern: entry.id, confidence, held };
}

/**
 * The entries a view can be classified as: active ones with at least one positive signal (an
 * entry with none, such as views/any-view.md, is for every view and never a classification),
 * limited to `options.appliesTo` when given.
 */
export function candidatePatterns(patterns: readonly PatternEntry[], options: ClassifyOptions = {}): PatternEntry[] {
  return patterns.filter(
    (entry) =>
      entry.status === "active" &&
      entry.signals.some((signal) => signal.weight > 0) &&
      (options.appliesTo === undefined || entry.appliesTo.some((kind) => options.appliesTo!.includes(kind))),
  );
}

export function classify(facts: ViewFacts, patterns: readonly PatternEntry[], options: ClassifyOptions = {}): Classification {
  const scores = candidatePatterns(patterns, options)
    .map((entry) => scorePattern(facts, entry))
    .sort((a, b) => b.confidence - a.confidence || a.pattern.localeCompare(b.pattern));
  const ask = (reason: QuestionReason, question: string, candidates: PatternScore[]): Classification => ({ kind: "question", reason, question, candidates, scores });

  if (!facts.has["has-fields"]) {
    return ask("not-a-form", "This view has no form fields, and discovery classifies only form views so far. What kind of view is it, and what should be tested on it?", []);
  }
  const [best] = scores;
  if (!best || best.confidence < CONFIDENCE_THRESHOLD) {
    const closest = scores.filter((score) => score.confidence > 0);
    const why = best ? `the closest is ${best.pattern} at ${shown(best.confidence)}, and ${shown(CONFIDENCE_THRESHOLD)} is needed` : "there is no active pattern to match";
    return ask("no-match", `No pattern matches this view with enough confidence (${why}). What kind of view is it?`, closest);
  }
  const close = scores.filter((score) => score !== best && round(best.confidence - score.confidence) <= CONFIDENCE_MARGIN);
  if (close.length > 0) {
    const named = [best, ...close].map((score) => `${score.pattern} (${shown(score.confidence)})`);
    return ask("ambiguous", `This view matches ${named.slice(0, -1).join(", ")} and ${named.at(-1)} about equally. Which one is it?`, [best, ...close]);
  }
  return { kind: "classification", pattern: best.pattern, confidence: best.confidence, scores };
}
