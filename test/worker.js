// The real Worker with a stand-in for Workers AI, so tests need no Cloudflare account.
// Test "images" are text such as "jpeg|red". red, red2 and rose have similar fingerprints,
// but only red and red2 are the same tool.
import worker from '../src/worker.js';

const VECTORS = { red: [1, 0, 0], red2: [0.9, 0.1, 0], rose: [0.95, 0.2, 0], blue: [0, 0, 1] };

const AI = {
  async run(model, { messages }) {
    const parts = messages[0].content;
    const tags = parts.filter((c) => c.type === 'image_url').map((c) => atob(c.image_url.url.split(',')[1]).split('|')[1]);
    if (tags.includes('down')) throw new Error('AI unavailable');
    if (model.includes('embedding')) return { data: [{ embedding: VECTORS[tags[0]] ?? [0, 1, 0] }] };
    const reply = parts[0].text === 'Photo 1:'
      ? { reason: 'test', same: tags[0].slice(0, 3) === tags[1].slice(0, 3) }
      : { name: `${tags[0]} drill`, description: `A ${tags[0]} drill.`, tags: [`${tags[0]} Tool`, 'drill', 'drill'] };
    return { choices: [{ message: { content: `\`\`\`json\n${JSON.stringify(reply)}\n\`\`\`` } }] };
  },
};

export default { fetch: (request, env, ctx) => worker.fetch(request, { ...env, AI }, ctx) };
