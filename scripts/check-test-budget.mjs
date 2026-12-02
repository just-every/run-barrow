import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const { cap, count: recorded } = JSON.parse(readFileSync(new URL('../test-budget.json', import.meta.url), 'utf8'));
const matches = execFileSync('git', [
  'grep', '-chE', '^[[:space:]]*(test|it)([.](only|skip|todo))?[[:space:]]*[(]',
  '--', ':(glob)tests/**/*.test.mjs',
], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
const count = matches.trim().split('\n').reduce((total, value) => total + Number(value), 0);
console.log(`Test budget: ${count} tests (recorded ${recorded}, cap ${cap})`);
if (count > cap || count !== recorded) process.exitCode = 1;
