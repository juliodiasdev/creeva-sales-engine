import { getSupabase, unwrap } from "../../lib/store";

export type BottleneckVerdict = "CONFIRMED" | "WRONG" | "UNKNOWN";

/** Veredito do vendedor sobre cada gargalo apontado pela IA (por título). */
export async function listBottleneckFeedback(
  companyId: number,
): Promise<Map<string, BottleneckVerdict>> {
  const rows = unwrap(
    await getSupabase()
      .from("bottleneck_feedback")
      .select("title,verdict")
      .eq("company_id", companyId),
  ) as { title: string; verdict: BottleneckVerdict }[];

  return new Map(rows.map((r) => [r.title, r.verdict]));
}
