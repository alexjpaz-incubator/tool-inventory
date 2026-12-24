// Pattern matching and naming with Workers AI.
import { Buffer } from 'node:buffer';

const EMBED_MODEL = '@cf/google/embeddinggemma-2';
const VISION_MODEL = '@cf/google/gemma-4-26b-a4b-it';

const DESCRIBE_PROMPT = `Name this tool for a home inventory. All photos show the same tool. Ignore the background.
Reply with JSON only: {"name": "...", "description": "...", "tags": ["..."]}
name: 2 to 6 words that end with the common name of the tool. Start with the brand if you can read it, then the size or type, e.g. "DeWalt 20V cordless drill", "Red Phillips screwdriver", "16 oz claw hammer".
description: one short sentence with markings, model number, size and color, as far as you can read them.
tags: 2 to 5 short lowercase tags someone would search for: the kind of tool ("drill"), what it is for ("plumbing", "woodworking"), brand, and power source ("cordless").`;

const SAME_TOOL_PROMPT = `Do both photos show the same physical tool? It must be the same kind of tool, with the same shape, size, colors, brand and markings. The angle, lighting, crop and background may differ, and a photo may show only part of the tool. Many tools look alike, so compare the handle, head and markings closely.
Reply with JSON only: {"reason": "<one short sentence>", "same": true or false}`;

// Fingerprints only shortlist tools: look-alikes score high too. isSameTool makes the actual decision.
// The number is the one the bag app uses for bags.
const MIN_SCORE = 0.7;

const dataUri = (bytes, type) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;

// Returns a unit-length Float32Array.
export async function embedImage(env, bytes, type) {
  const res = await env.AI.run(EMBED_MODEL, {
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: dataUri(bytes, type) } }] }],
  });
  const v = Float32Array.from(res.data[0].embedding);
  const length = Math.hypot(...v);
  if (!length) throw new Error('Empty embedding');
  return v.map((x) => x / length);
}

const text = (t) => ({ type: 'text', text: t });
const picture = ({ data, type }) => ({ type: 'image_url', image_url: { url: dataUri(data, type) } });

// The one place that talks to the vision model; swap it here to use another one.
async function askVision(env, content) {
  const res = await env.AI.run(VISION_MODEL, {
    messages: [{ role: 'user', content }],
    max_completion_tokens: 300,
    temperature: 0,
    chat_template_kwargs: { enable_thinking: false },
  });
  const reply = res.choices[0].message.content;
  return JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
}

export async function describeTool(env, images) {
  const { name, description, tags } = await askVision(env, [text(DESCRIBE_PROMPT), ...images.map(picture)]);
  const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  return { name: clean(name, 200), notes: clean(description, 2000), tags: Array.isArray(tags) ? tags : [] };
}

export async function isSameTool(env, a, b) {
  const { same } = await askVision(env, [text('Photo 1:'), picture(a), text('Photo 2:'), picture(b), text(SAME_TOOL_PROMPT)]);
  return same === true;
}

export const encodeEmbedding = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');

function decodeEmbedding(s) {
  const bytes = Uint8Array.from(Buffer.from(s, 'base64'));
  return new Float32Array(bytes.buffer);
}

// Tools with a photo similar to any of the targets, most similar first.
// rows: [{ key, tool_id, embedding }]; returns [{ tool_id, key, target, score }] with the best pair of photos.
export function rankTools(targets, rows, limit = 3) {
  const best = new Map();
  for (const row of rows) {
    const v = decodeEmbedding(row.embedding);
    targets.forEach((t, target) => {
      if (v.length !== t.length) return;
      let score = 0;
      for (let i = 0; i < v.length; i++) score += v[i] * t[i];
      if (score >= MIN_SCORE && score > (best.get(row.tool_id)?.score ?? 0)) {
        best.set(row.tool_id, { tool_id: row.tool_id, key: row.key, target, score });
      }
    });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
