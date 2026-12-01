import type { Attempt } from "./quiz-attempts.js";

function categoryScores({ questions, answers }: Attempt) {
  if (!questions.some(({ question }) => question.category)) return [];
  const correctIds = new Set(answers.filter(answer => answer.review.correct).map(answer => answer.questionId));
  const scores = new Map<string, { category: string; correct: number; total: number }>();
  for (const { question } of questions) {
    const category = question.category ?? "Uncategorized";
    const score = scores.get(category) ?? { category, correct: 0, total: 0 };
    score.total++;
    if (correctIds.has(question.id)) score.correct++;
    scores.set(category, score);
  }
  return [...scores.values()];
}

export function finalScore(attempt: Attempt) {
  const correct = attempt.answers.filter(answer => answer.review.correct).length;
  const total = attempt.questions.length;
  const rawPercent = 100 * correct / total;
  const scoring = attempt.useScoring === false ? undefined : attempt.scoring;
  const counts = categoryScores(attempt);
  // Add fractional hundredths of a percent exactly so a strict passing mark
  // and an inclusive one agree on where equality lies, even for repeating fractions.
  let numerator = BigInt(correct * 10000);
  let denominator = BigInt(total);
  if (scoring?.weights) {
    numerator = 0n;
    denominator = 1n;
  }
  const domains = counts.map(domain => {
    const percent = 100 * domain.correct / domain.total;
    const weight = scoring?.weights?.find(item => item.domain === domain.category)?.percent;
    if (weight === undefined) return { ...domain, percent };
    const earned = BigInt(Math.round(weight * 100) * domain.correct);
    numerator = numerator * BigInt(domain.total) + earned * denominator;
    denominator *= BigInt(domain.total);
    return { ...domain, percent, weight, contribution: weight * domain.correct / domain.total };
  });
  const mark = scoring?.passingMark;
  const threshold = mark && BigInt(Math.round(mark.percent * 100)) * denominator;
  return {
    categoryScores: counts.length ? counts : undefined,
    scoreDetails: {
      rawPercent, domains, scoring, scoringNote: attempt.scoringNote,
      ...(scoring?.weights && { weightedPercent: Number(numerator) / Number(denominator) / 100 }),
      ...(threshold !== undefined && { passed: mark!.comparison === "above" ? numerator > threshold : numerator >= threshold }),
    },
  };
}
