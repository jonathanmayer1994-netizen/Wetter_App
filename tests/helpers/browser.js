/** Ersatz für Browser-Schnittstellen, die es unter Node nicht gibt. */

/** Webspeicher im Arbeitsspeicher; gilt für die ganze Testdatei. */
export function installStorage() {
  const entries = new Map();
  globalThis.localStorage = /** @type {any} */ ({
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, String(value)); },
    removeItem: (key) => { entries.delete(key); },
    clear: () => entries.clear()
  });
  return entries;
}

/**
 * Ersetzt `fetch` durch feste Antworten. Jede Zeile ist `[Teil der Adresse, Antwort]`; eine Zahl steht für einen HTTP-Fehler,
 * ein Fehler für ein ausgefallenes Netz, eine Funktion bekommt die Adresse. Ohne Treffer kommt 404.
 * @returns {{ calls: string[], restore: () => void }}
 */
export function mockFetch(routes) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const hit = routes.find(([part]) => url.includes(part));
    let answer = hit ? hit[1] : 404;
    if (typeof answer === 'function') answer = await answer(url);
    if (answer instanceof Error) throw answer;
    if (answer instanceof Response) return answer;
    return typeof answer === 'number' ? new Response('{}', { status: answer }) : new Response(JSON.stringify(answer));
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}
