import { getSupabase } from "./supabase";

export { getSupabase };

interface PostgrestResult<T> {
  data: T | null;
  error: { message: string; code?: string } | null;
}

/** Converte o retorno {data, error} do Supabase em exceção. */
export function unwrap<T>(result: PostgrestResult<T>): T {
  if (result.error) throw new Error(result.error.message);

  return result.data as T;
}
