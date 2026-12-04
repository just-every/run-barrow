import { readFileSync, writeFileSync } from 'node:fs';

const mode = process.argv[2];
if (!['write', 'check'].includes(mode)) throw new Error('Use agent-docs.mjs write or check.');

const surface = JSON.parse(readFileSync('agent-surface.json', 'utf8'));
const lines = [
  '# Barrow agent tools',
  '',
  '<!-- Generated from agent-surface.json by node scripts/agent-docs.mjs write. -->',
  '',
  `Use the installation’s \`/mcp\` as a ${surface.specialist} with a current scoped grant.`,
  'Read an authorized account and its catalogue, validate a cart, then prepare a draft for a person to submit and approve.',
  'See the [agent door guide](AGENT-DOOR.md) for authentication, consent, policy and audit.',
  '',
  '| Tool | Scope | Effect | Policy classes |',
  '| --- | --- | --- | --- |',
];
for (const tool of surface.tools) {
  lines.push(`| \`${tool.name}\` | \`${tool.scope}\` | ${tool.readOnly ? 'Read' : 'Prepare'} | ${tool.classes.join(', ')} |`);
}

const path = 'docs/agents.md';
const markdown = lines.join('\n') + '\n';
if (mode === 'write') writeFileSync(path, markdown);
else if (readFileSync(path, 'utf8') !== markdown) throw new Error(`${path} is stale. Run node scripts/agent-docs.mjs write.`);
