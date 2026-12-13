import type { SavedInterview } from "../../shared/schemas/saved-interviews";

export function interviewCounts(
  interview: SavedInterview,
  pending: { answer: string; contextOnly: boolean; revision: number } | null,
) {
  const completed = interview.history.filter(
    (item) => item.kind !== "note",
  ).length;
  const hasQuestion = interview.output?.reply.kind === "question";
  let pendingAnswer = false;
  if (hasQuestion && interview.state === "running") {
    pendingAnswer = !!(
      interview.output?.pendingContext
        ? interview.output.priorDraft
        : interview.draftAnswer
    )?.trim();
  } else if (hasQuestion && pending?.revision === interview.revision) {
    pendingAnswer = !!(
      pending.contextOnly
        ? interview.output?.priorDraft || interview.draftAnswer
        : pending.answer
    )?.trim();
  }
  return {
    questions: completed + Number(hasQuestion),
    answers: completed + Number(pendingAnswer),
  };
}
