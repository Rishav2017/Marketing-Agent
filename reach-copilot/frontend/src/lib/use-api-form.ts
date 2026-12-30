import { zodResolver } from "@hookform/resolvers/zod";
import { useCallback, useState } from "react";
import { useForm, type DefaultValues, type FieldValues, type Path } from "react-hook-form";
import type { z } from "zod";
import { ApiError, type FieldProblem } from "@/lib/api/client";
import { asSentence } from "@/lib/api/describe-error";

interface Options<Values> {
  defaultValues?: DefaultValues<Values>;
  /** The refused inputs, when the backend names them another way or in another code. */
  fieldsOf?: (error: ApiError) => readonly FieldProblem[];
}

/**
 * A form that sends its values to the backend and shows what went wrong: next to the inputs
 * where possible, otherwise as `problem`. Input names match the backend's.
 *
 * Lists are typed one per line, so a problem with "keywords.3" is shown at "keywords" as line 4.
 */
export function useApiForm<Values extends FieldValues>(
  schema: z.ZodType<Values, Values>,
  { defaultValues, fieldsOf = (error) => error.fields }: Options<Values> = {},
) {
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues });
  const { handleSubmit, setError } = form;
  const [problem, setProblem] = useState<ApiError | null>(null);

  const clearProblem = useCallback(() => setProblem(null), []);

  function showError(error: unknown, values: Values) {
    if (!(error instanceof ApiError)) throw error;
    const fields = fieldsOf(error);
    const shown = new Set<string>();
    let unknown = fields.length === 0;
    for (const { field, message } of fields) {
      const [name, index] = field.split(".");
      if (!Object.hasOwn(values, name)) {
        unknown = true;
      } else if (!shown.has(name)) {
        const line = /^\d+$/.test(index ?? "") ? `Line ${Number(index) + 1}: ` : "";
        setError(
          name as Path<Values>,
          { message: line + asSentence(message) },
          { shouldFocus: shown.size === 0 },
        );
        shown.add(name);
      }
    }
    if (unknown) setProblem(error);
  }

  function submit(send: (values: Values) => Promise<void>) {
    return handleSubmit(async (values) => {
      setProblem(null);
      try {
        await send(values);
      } catch (error) {
        showError(error, values);
      }
    });
  }

  return { ...form, problem, submit, clearProblem };
}
