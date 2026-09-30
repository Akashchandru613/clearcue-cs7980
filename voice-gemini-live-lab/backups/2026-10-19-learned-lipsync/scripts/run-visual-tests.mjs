// Runs every plan in tests/visual/ through scripts/visual-test.mjs and builds a
// contact sheet per plan.   npm run test:visual [-- <filter>]
// Output: test-output/visual/<plan>/*.png and test-output/visual/<plan>.png
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test-output', 'visual');
const filter = process.argv[2] ?? '';
const plans = readdirSync(path.join(ROOT, 'tests', 'visual')).filter((f) => f.endsWith('.json') && f.includes(filter)).sort();

const run = (cmd, args, env = {}) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (code) => resolve({ code, output }));
  });

const results = [];
for (const file of plans) {
  const name = file.replace(/\.json$/, '');
  const plan = JSON.parse(readFileSync(path.join(ROOT, 'tests', 'visual', file), 'utf8'));
  const dir = path.join(OUT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  process.stdout.write(`▶ ${plan.title ?? name} … `);
  let mock = null;
  const env = {};
  if (plan.mock) {
    mock = spawn(process.execPath, ['tests/mock-live-server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: '8798' }, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 600));
    Object.assign(env, { GEMINI_API_KEY: 'mock-key', GEMINI_LIVE_WS_URL: 'ws://127.0.0.1:8798/' });
  }
  const t0 = Date.now();
  const { code, output } = await run(process.execPath, ['scripts/visual-test.mjs', path.join('tests', 'visual', file), dir], env);
  mock?.kill('SIGKILL');
  const sheet = path.join(OUT, `${name}.png`);
  await run('python3', ['-I', 'scripts/contact-sheet.py', dir, sheet, String(plan.sheet?.columns ?? 4), String(plan.sheet?.tile ?? 300)]);
  const seconds = ((Date.now() - t0) / 1000).toFixed(0);
  results.push({ name, ok: code === 0, seconds, sheet });
  console.log(code === 0 ? `pass (${seconds} s)` : `FAIL (${seconds} s)`);
  if (code !== 0 || process.env.VERBOSE) console.log(output.replace(/^/gm, '    '));
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} plans passed. Contact sheets:`);
for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${path.relative(ROOT, r.sheet)}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
