// The skill's text must say only what the code does: commands, flags, fields and codes.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { loadStepFile } from '../skills/walkthrough-video/scripts/lib/stepfile.mjs';
import { tmpDir } from './helpers.mjs';

const skill = new URL('../skills/walkthrough-video/', import.meta.url);
const read = (file) => readFileSync(new URL(file, skill), 'utf8');
const list = (dir) => readdirSync(new URL(dir, skill)).filter((file) => !file.startsWith('.'));

const referenceFiles = () => list('references/').map((file) => `references/${file}`);
const textFiles = () => ['SKILL.md', ...referenceFiles()];
const commands = () => list('scripts/commands/').map((file) => file.replace(/\.mjs$/, ''));
const matches = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);
const sorted = (values) => [...new Set(values)].sort();

/** The text under "## <title>", up to the next second-level heading. */
function part(text, title) {
  const found = text.split(/^## /m).find((chunk) => chunk.startsWith(`${title}\n`));
  assert.ok(found, `no "## ${title}" heading`);
  return found;
}

const errorCodes = () => matches(
  /const HINTS = \{([\s\S]*?)\n\};/.exec(read('scripts/lib/errors.mjs'))[1],
  /^\s*([A-Z_]+):/gm,
);
const warningCodes = () => matches(read('scripts/lib/warnings.mjs'), /(?:warn\(|code: )'([A-Z_]+)'/g);

function frontmatter() {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(read('SKILL.md'));
  assert.ok(block, 'SKILL.md has no frontmatter');
  const pairs = [...block[1].matchAll(/^([\w-]+):[ \t]*(.*)$/gm)];
  return Object.fromEntries(pairs.map(([, key, value]) => [key, value]));
}

test('frontmatter is standard', () => {
  const fields = frontmatter();
  for (const key of Object.keys(fields)) {
    assert.ok(['name', 'description', 'license', 'metadata'].includes(key), `unexpected key ${key}`);
  }
  assert.equal(fields.name, 'walkthrough-video');
  assert.ok(fields.description.length > 0 && fields.description.length <= 1024);
  // unquoted YAML would read ": " as the start of a mapping
  assert.doesNotMatch(fields.description, /^[^"'].*(: | #)/);
  assert.equal(fields.license, 'MIT');
});

test('workflow comes first', () => {
  const text = read('SKILL.md');
  assert.equal(/^## (.+)$/m.exec(text)[1], 'Workflow');
  assert.ok(text.trimEnd().split('\n').length < 200);
});

/** Command name to the options that cli.mjs takes its flags from. */
const commandOptions = async () => Object.fromEntries(await Promise.all(commands().map(
  async (name) => [name, (await import(new URL(`scripts/commands/${name}.mjs`, skill))).options],
)));

test('no drift: commands and flags', async () => {
  const known = commands();
  const flagsOf = {};
  for (const [name, { usage, flags = {} }] of Object.entries(await commandOptions())) {
    flagsOf[name] = new Set(Object.keys(flags).map((flag) => `--${flag}`));
    assert.match(usage, new RegExp(`^Usage: cli\\.mjs ${name}( |$)`));
    assert.deepEqual(sorted(matches(usage, /(--[a-z][a-z-]*)/g)), sorted([...flagsOf[name]]), name);
  }
  const anyFlag = new Set(known.flatMap((name) => [...flagsOf[name]]));
  const themeProperties = new Set(matches(read('assets/themes/default.css'), /(--wt-[a-z-]+)/g));
  // a command is named as "cli.mjs render" or as `render`
  const named = new RegExp(`cli\\.mjs ([a-z]+)|\`(${known.join('|')})[\` ]`, 'g');
  for (const file of textFiles()) {
    const text = read(file);
    for (const command of matches(text, /cli\.mjs ([a-z<][\w<>-]*)/g)) {
      assert.ok(known.includes(command) || command === '<command>', `${file}: no command "${command}"`);
    }
    for (const line of text.split('\n')) {
      for (const found of line.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)) {
        const [flag] = found;
        if (themeProperties.has(flag)) continue;
        // the last command named before the flag on its line; with none, any command's flag
        const before = [...line.slice(0, found.index).matchAll(named)].at(-1);
        const command = before?.[1] ?? before?.[2];
        assert.ok((command ? flagsOf[command] : anyFlag).has(flag),
          `${file}: ${command ?? 'no command'} has no flag "${flag}"`);
      }
    }
  }
  assert.deepEqual(sorted(matches(read('SKILL.md'), /cli\.mjs ([a-z]+)/g)), sorted(known));
});

test('the step file examples load', async () => {
  const dir = await tmpDir();
  try {
    for (const file of ['references/step-file.md', 'references/sign-in.md']) {
      // a block that starts with "{" is a whole step file
      const examples = matches(read(file), /```json\n(\{[\s\S]*?)```/g);
      assert.ok(examples.length > 0, `${file} has no example`);
      for (const example of examples) {
        const target = path.join(dir, 'example.json');
        await writeFile(target, example);
        await assert.doesNotReject(loadStepFile(target), file);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('no drift: step file fields and actions', () => {
  const schema = JSON.parse(read('schemas/walkthrough.schema.json'));
  const properties = [];
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return;
    // "if" blocks only repeat property names
    if (node.additionalProperties === false) properties.push(...Object.keys(node.properties));
    Object.values(node).forEach(walk);
  };
  walk(schema);
  const actions = schema.definitions.step.properties.action.enum;

  const text = read('references/step-file.md');
  const firstColumn = (chunk) => matches(chunk, /^\| `([^`]+)` \|/gm);
  assert.deepEqual(sorted(firstColumn(part(text, 'Actions'))), sorted(actions));
  for (const name of firstColumn(text)) {
    assert.ok(properties.includes(name) || actions.includes(name), `"${name}" is not in the schema`);
  }
  for (const name of properties) assert.ok(firstColumn(text).includes(name), `"${name}" is not described`);
});

test('no drift: error and warning codes', () => {
  const text = read('references/troubleshooting.md');
  assert.deepEqual(sorted(matches(part(text, 'Errors'), /^### ([A-Z_]+)$/gm)), sorted(errorCodes()));
  assert.deepEqual(sorted(matches(part(text, 'Warnings'), /^### ([A-Z_]+)$/gm)), sorted(warningCodes()));
  const known = new Set([...errorCodes(), ...warningCodes()]);
  for (const file of textFiles()) {
    for (const code of matches(read(file), /\b([A-Z]+(?:_[A-Z]+)+)\b/g)) {
      assert.ok(known.has(code), `${file}: unknown code ${code}`);
    }
  }
});

test('removed warning codes are gone and every current one is explained', () => {
  for (const file of textFiles()) {
    assert.doesNotMatch(read(file), /HOLD_TOO_SHORT|LABEL_COVERS_TARGET/, file);
  }
  const text = read('references/troubleshooting.md');
  assert.equal(warningCodes().length, 3);
  for (const code of warningCodes()) assert.ok(text.includes(code), `${code} is not explained`);
});

test('the installed dependencies are ignored by git', () => {
  assert.ok(read('scripts/.gitignore').split('\n').includes('node_modules/'));
});

test('assistant-neutral', () => {
  for (const file of textFiles()) {
    assert.doesNotMatch(read(file), /Claude in Chrome|mcp__|browser_agent/, file);
  }
});

test('routing evals are well formed', () => {
  const cases = JSON.parse(readFileSync(new URL('../evals/skill-routing.json', import.meta.url), 'utf8'));
  for (const { query, should_trigger: expected } of cases) {
    assert.ok(typeof query === 'string' && query.length > 0);
    assert.equal(typeof expected, 'boolean');
  }
  assert.ok(cases.filter((entry) => entry.should_trigger).length >= 8);
  assert.ok(cases.filter((entry) => !entry.should_trigger).length >= 8);
  assert.equal(new Set(cases.map((entry) => entry.query)).size, cases.length);
});

test('nothing says that the project .gitignore is written', () => {
  for (const file of textFiles()) {
    assert.doesNotMatch(read(file), /(add|append|creat)[^.]*project's (own )?`\.gitignore`/, file);
  }
});

test('every field that render compares is named where a new filming is described', () => {
  for (const file of ['SKILL.md', 'references/step-file.md', 'references/troubleshooting.md']) {
    for (const field of ['hide', 'settle', 'viewport', 'baseUrl', 'setup', 'auth']) {
      assert.ok(read(file).includes(`\`${field}\``), `${file}: ${field}`);
    }
  }
});

test('record --stills is documented, with what it replaces', () => {
  const text = part(read('references/step-file.md'), 'Stills');
  assert.match(text, /record <file> --stills/);
  assert.match(text, /raw\.mp4/);
});

test('the short description fits 64 characters', () => {
  const found = /short_description: "(.*)"/.exec(read('agents/openai.yaml'));
  assert.ok(found && found[1].length <= 64, found?.[1]);
});
