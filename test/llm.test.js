import test from 'node:test';
import assert from 'node:assert/strict';
import { synthesizeExplanation } from '../lib/llm.js';

const originalKey = process.env.GROQ_API_KEY;
const originalFetch = globalThis.fetch;

function restoreEnv() {
  if (originalKey === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = originalKey;
  globalThis.fetch = originalFetch;
}

test('without GROQ_API_KEY returns false/null and does not call fetch', async (t) => {
  t.after(restoreEnv);
  delete process.env.GROQ_API_KEY;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('fetch must not be called');
  };

  const result = await synthesizeExplanation([], 'SKIP', 0);
  assert.deepEqual(result, { aiGenerated: false, aiExplanation: null });
  assert.equal(fetchCalls, 0);
});

test('with dummy key and successful fetch returns true with model openai/gpt-oss-120b', async (t) => {
  t.after(restoreEnv);
  process.env.GROQ_API_KEY = 'dummy-test-key';
  let sentBody = null;
  globalThis.fetch = async (_url, opts) => {
    sentBody = JSON.parse(opts.body);
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'Stubbed explanation from Groq.' } }],
      }),
    };
  };

  const result = await synthesizeExplanation(
    [{ name: 'site', status: 'pass', evidence: null }],
    'GRIND',
    90
  );
  assert.equal(result.aiGenerated, true);
  assert.equal(result.aiExplanation, 'Stubbed explanation from Groq.');
  assert.equal(sentBody.model, 'openai/gpt-oss-120b');
  // The explanation is rendered as Markdown, so the model is asked for
  // well-formed block Markdown (table rows and bullets on their own lines).
  assert.match(sentBody.messages[0].content, /well-formed Markdown/);
  assert.match(sentBody.messages[0].content, /one check per row/);
});

test('with dummy key and 401 fetch returns false/null without throwing', async (t) => {
  t.after(restoreEnv);
  process.env.GROQ_API_KEY = 'dummy-test-key';
  globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });

  const result = await synthesizeExplanation([], 'CAUTION', 50);
  assert.deepEqual(result, { aiGenerated: false, aiExplanation: null });
});
