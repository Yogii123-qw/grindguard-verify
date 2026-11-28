/**
 * Generate an AI explanation using Groq if an API key is present.
 * Returns a stable object; never throws.
 */
export async function synthesizeExplanation(checks, verdict, score) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return { aiGenerated: false, aiExplanation: null };
  }

  const systemMsg = {
    role: "system",
    content:
      "Summarize the security check results for a user in well-formed Markdown. " +
      "Write one short paragraph with the verdict in bold, then a table with " +
      "Check, Result, and Details columns with one check per row (each row on " +
      "its own line), then up to three bullet points, each starting with '- ' " +
      "on its own line, on what the user should do next. Keep it under 150 words.",
  };

  const userContent = `Verdict: ${verdict}
Score: ${score}
Checks:
${checks
    .map(
      (c) =>
        `- ${c.name}: ${c.status}${
          c.evidence ? ` (evidence: ${c.evidence})` : ""
        }`
    )
    .join("\n")}`;

  const userMsg = { role: "user", content: userContent };

  const body = {
    model: "openai/gpt-oss-120b",
    messages: [systemMsg, userMsg],
    temperature: 0.7,
  };

  try {
    const resp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    if (!resp.ok) throw new Error("HTTP error");

    const data = await resp.json();
    const content =
      data?.choices?.[0]?.message?.content?.trim?.() ?? null;

    if (typeof content !== "string") throw new Error("Invalid response");

    return { aiGenerated: true, aiExplanation: content };
  } catch {
    return { aiGenerated: false, aiExplanation: null };
  }
}
