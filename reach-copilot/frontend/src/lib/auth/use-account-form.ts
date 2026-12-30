import { useLayoutEffect } from "react";
import type { FieldValues } from "react-hook-form";
import type { z } from "zod";
import type { ApiError } from "@/lib/api/client";
import { useApiForm } from "@/lib/use-api-form";

function fieldsOf(error: ApiError) {
  return error.code === "weak_password"
    ? [{ field: "password", message: error.message }]
    : error.fields;
}

/**
 * The form of a page about signing in. It is emptied when the page is left.
 *
 * There are no default values, so text typed or filled in before the page is ready is kept.
 */
export function useAccountForm<Values extends FieldValues>(schema: z.ZodType<Values, Values>) {
  const form = useApiForm(schema, { fieldsOf });
  const { reset, clearProblem } = form;

  // Next.js keeps earlier pages in memory. Do not leave a password in them.
  useLayoutEffect(
    () => () => {
      reset();
      clearProblem();
    },
    [reset, clearProblem],
  );

  return form;
}
