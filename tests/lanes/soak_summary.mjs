// Failure classification and totals for the bot dogfight soak.

// A short, stable name for why a run failed: the first error line, with its
// JSON evidence, numbers and ids removed so the same failure counts together.
export function failureType(logText) {
  const match = String(logText).match(/^\s*(?:Uncaught )?[A-Za-z]*Error: (.*)$/m);
  if (!match) return "no error line (see log)";
  return match[1]
    .replace(/\s*[:(]?\s*[{[].*$/, "")
    .replace(/\b0x[0-9a-f]+\b/gi, "N")
    .replace(/-?\d+(\.\d+)?/g, "N")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160) || "empty error message";
}

export function soakSummary(results) {
  const passed = results.filter((result) => result.ok).length;
  const failureTypes = {};
  for (const result of results) {
    if (!result.ok) failureTypes[result.failureType] = (failureTypes[result.failureType] ?? 0) + 1;
  }
  return {
    runs: results.length,
    passed,
    passRate: results.length ? Number((passed / results.length).toFixed(3)) : 0,
    failureTypes: Object.fromEntries(Object.entries(failureTypes).sort((a, b) => b[1] - a[1])),
  };
}
