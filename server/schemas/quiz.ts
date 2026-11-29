import { z } from "zod";

const choiceSchema = z.object({ id: z.string(), label: z.string() });

export const questionSchema = z.object({
  id: z.string(),
  prompt: z.string(),
  choices: z.array(choiceSchema).min(2),
});

export const submissionSchema = z.strictObject({
  questionId: z.string().min(1),
  choiceId: z.string().min(1),
});

export const feedbackSchema = z.object({
  correct: z.boolean(),
  message: z.string(),
});

export type Question = z.infer<typeof questionSchema>;
