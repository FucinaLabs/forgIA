import assert from "node:assert/strict";
import test from "node:test";
import { interviewCounts } from "../../app/utils/interview-counts";
import type { SavedInterview } from "../../shared/schemas/saved-interviews";

test("interview recap counts questions and answers, excluding additional notes", () => {
  const interview = {
    revision: 1,
    state: "question",
    draftAnswer: "",
    history: [
      { question: "First?", answer: "Yes" },
      { kind: "note", question: "", answer: "Extra context" },
    ],
    output: { reply: { kind: "question", question: "Next?" } },
  } as SavedInterview;
  assert.deepEqual(interviewCounts(interview, null), {
    questions: 2,
    answers: 1,
  });
  assert.deepEqual(
    interviewCounts(interview, {
      revision: 1,
      answer: "No",
      contextOnly: false,
    }),
    { questions: 2, answers: 2 },
  );
  assert.deepEqual(
    interviewCounts(interview, {
      revision: 1,
      answer: "More",
      contextOnly: true,
    }),
    { questions: 2, answers: 1 },
  );
  interview.state = "running";
  interview.draftAnswer = "No";
  assert.deepEqual(interviewCounts(interview, null), {
    questions: 2,
    answers: 2,
  });
  interview.output!.pendingContext = true;
  assert.deepEqual(interviewCounts(interview, null), {
    questions: 2,
    answers: 1,
  });
  interview.output!.priorDraft = "No";
  assert.deepEqual(interviewCounts(interview, null), {
    questions: 2,
    answers: 2,
  });
});
