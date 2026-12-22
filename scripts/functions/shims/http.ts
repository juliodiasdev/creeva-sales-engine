// Substitui src/lib/http.ts nas Edge Functions: lá não há Tauri, o fetch normal já não tem CORS.
export function httpFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, init);
}
