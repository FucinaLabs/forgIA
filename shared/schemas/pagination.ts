import { z } from "zod";
export const pageSizes = [10, 20, 50, 100];
export const pageSizeSchema = z.coerce
  .number()
  .int()
  .refine((value) => pageSizes.includes(value))
  .optional();

export function activityPageFields<State extends string>(
  state: z.ZodType<State, string>,
) {
  return {
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: pageSizeSchema,
    states: z
      .string()
      .max(200)
      .transform((value) => value.split(","))
      .pipe(z.array(state))
      .optional(),
  };
}
export type ActivityPage<State extends string> = {
  page?: number;
  pageSize?: number;
  states?: State[];
};
export type ActivityPageQuery = {
  page: number;
  pageSize: number;
  states?: string;
};
export type ActivityList<T> = { items: T[]; total: number; active: boolean };
