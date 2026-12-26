import { SkillsExtension, skillEntry } from '@modelcontextprotocol/server/ext/skills';
import text from '../../skills/transit-mcp/SKILL.md' with { type: 'text' };
import { PUBLIC_24H } from './shared';

const uri = 'skill://transit-mcp/SKILL.md';
// Compute the digest only on a skill request, inside the Worker's I/O context.
const entry = () => skillEntry('transit-mcp', { 'SKILL.md': text });

export const transitSkills = new SkillsExtension({
  cacheHint: PUBLIC_24H,
  strict: true,
  source: {
    async list() { return { skills: [await entry()] }; },
    async get(requested) { return requested === uri ? entry() : undefined; },
    async read(requested) { return requested === uri ? { text, mimeType: 'text/markdown' } : undefined; },
  },
});
