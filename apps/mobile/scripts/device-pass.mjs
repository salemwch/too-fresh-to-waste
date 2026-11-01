#!/usr/bin/env node
/**
 * The release device pass in one command: runs the Maestro flows in
 * `apps/mobile/.maestro` on a USB-attached Android phone.
 *
 *   pnpm --filter @foodwaste/mobile test:device
 *   pnpm --filter @foodwaste/mobile test:device --device 3f9eedc6
 *   pnpm --filter @foodwaste/mobile test:device --include-tags locale
 *   pnpm --filter @foodwaste/mobile test:device --exclude-tags signed-out
 *
 * - Device: `--device`, else ANDROID_SERIAL, else the only attached device.
 * - Tags: `--include-tags a,b` keeps flows that have one of them;
 *   `--exclude-tags a,b` replaces the default exclusions (DEFAULT_EXCLUDED).
 *   The script reads each flow's `tags:` and hands Maestro the chosen files,
 *   so the font-scale run gets exactly the selected `a11y` flows.
 * - Flows tagged `a11y` run in a second Maestro run with the phone's font
 *   scale at `--font-scale` (default LARGEST_FONT_SCALE); the previous value is
 *   put back in a `finally`, also after a failure or Ctrl+C.
 * - Exits non-zero when any flow fails, or when nothing could run.
 *
 * The flows run against whatever API the installed build points at: the dev
 * flavour on a phone signed in to production is production. See
 * `.maestro/README.md` for what each flow writes and restores.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FLOWS_DIR = '.maestro';

/**
 * Flows that cannot run against a phone left signed in (`signed-out`), and the
 * notification-settings flow, which needs the favourite-back consent already
 * granted on the account (`consent-granted`, see the README).
 */
const DEFAULT_EXCLUDED = ['signed-out', 'consent-granted'];

/** The tag whose flows run at the largest font scale. */
const LARGE_TEXT_TAG = 'a11y';

/**
 * The largest system font scale offered on the phones of the device pass:
 * OPPO ColorOS 11 "Extra large" (its Settings app's `entryvalues_font_size`
 * is 0.9, 1.0, 1.15, 1.35, 1.6). Stock Android stops at 1.3.
 */
const LARGEST_FONT_SCALE = '1.6';

function fail(message) {
  console.error(`device-pass: ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const options = {
    device: undefined,
    include: [],
    exclude: DEFAULT_EXCLUDED,
    fontScale: LARGEST_FONT_SCALE,
  };
  const list = value =>
    value
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, inline] = argv[i].split('=', 2);
    const value = () => {
      if (inline !== undefined) return inline;
      i += 1;
      if (argv[i] === undefined) fail(`${flag} needs a value`);
      return argv[i];
    };
    if (flag === '--device') options.device = value();
    else if (flag === '--include-tags') options.include = list(value());
    else if (flag === '--exclude-tags') options.exclude = list(value());
    else if (flag === '--font-scale') options.fontScale = value();
    else fail(`unknown option ${argv[i]}`);
  }
  if (!/^\d+(\.\d+)?$/.test(options.fontScale))
    fail(`--font-scale must be a number, got ${options.fontScale}`);
  return options;
}

function adb(device, args) {
  const result = spawnSync('adb', [...(device ? ['-s', device] : []), ...args], {
    encoding: 'utf8',
  });
  if (result.error) throw new Error(`adb could not start: ${result.error.message}`);
  const output = [result.stdout, result.stderr].join(' ').trim();
  // `adb shell` can exit 0 after the command on the phone threw, so read the text too.
  if (result.status !== 0 || /^Exception occurred/m.test(output)) {
    const hint = output.includes('WRITE_SETTINGS')
      ? ' (ColorOS: turn on Developer options > "Disable permission monitoring" to let adb change font_scale)'
      : '';
    const firstLine = output.split(/\r?\n/)[0];
    throw new Error(`adb ${args.join(' ')} failed: ${firstLine}${hint}`);
  }
  return result.stdout.trim();
}

function pickDevice(requested) {
  const attached = adb(undefined, ['devices'])
    .split(/\r?\n/)
    .slice(1)
    .map(line => line.trim().split(/\s+/))
    .filter(([id, state]) => id && state === 'device')
    .map(([id]) => id);
  if (requested) {
    if (!attached.includes(requested))
      fail(`device ${requested} is not attached (attached: ${attached.join(', ') || 'none'})`);
    return requested;
  }
  if (attached.length !== 1) {
    fail(`${attached.length} devices attached; pass --device or set ANDROID_SERIAL`);
  }
  return attached[0];
}

/** The `tags:` list of a flow's header (the part before `---`). */
function flowTags(file) {
  const header = fs.readFileSync(file, 'utf8').split(/^---\s*$/m)[0];
  const block = header.match(/^tags:\s*\r?\n((?:[ \t]+-[^\n]*\r?\n?)+)/m);
  if (!block) return [];
  return block[1]
    .split(/\r?\n/)
    .map(line =>
      line
        .replace(/^\s*-\s*/, '')
        .replace(/\s+#.*$/, '')
        .trim(),
    )
    .filter(Boolean);
}

/** The top-level flows that pass the tag filters (subflows/ only runs from a flow). */
function selectFlows(include, exclude) {
  const dir = path.join(APP_ROOT, FLOWS_DIR);
  return fs
    .readdirSync(dir)
    .filter(name => /\.ya?ml$/.test(name))
    .map(name => ({ name, file: path.join(FLOWS_DIR, name), tags: flowTags(path.join(dir, name)) }))
    .filter(({ tags }) => include.length === 0 || tags.some(tag => include.includes(tag)))
    .filter(({ tags }) => !tags.some(tag => exclude.includes(tag)));
}

/** The Maestro run in progress, stopped when the script is interrupted. */
let running;

/** Signals that end the script early; the font-scale `finally` must still run. */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];

function runMaestro(device, flows) {
  const args = ['--device', device, 'test', ...flows.map(flow => flow.file)];
  console.log(`\n$ maestro ${args.join(' ')}`);
  return new Promise(resolve => {
    // maestro is a .bat on Windows, which only a shell can start. No argument
    // here holds a space: the flow paths are relative to APP_ROOT.
    const child = spawn('maestro', args, {
      cwd: APP_ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    running = child;
    child.on('error', error => {
      console.error(`device-pass: maestro could not start (${error.message}); is it on PATH?`);
      running = undefined;
      resolve(1);
    });
    child.on('exit', code => {
      running = undefined;
      resolve(code ?? 1);
    });
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const device = pickDevice(options.device ?? process.env.ANDROID_SERIAL);

  const selected = selectFlows(options.include, options.exclude);
  const normal = selected.filter(({ tags }) => !tags.includes(LARGE_TEXT_TAG));
  const largeText = selected.filter(({ tags }) => tags.includes(LARGE_TEXT_TAG));

  if (normal.length === 0 && largeText.length === 0) fail('no flow matches these tags');
  console.log(
    `device-pass: ${device}; flows: ${[...normal, ...largeText].map(f => f.name).join(', ')}`,
  );

  let failed = false;
  if (normal.length > 0) {
    failed = (await runMaestro(device, normal)) !== 0 || failed;
  }

  if (largeText.length > 0) {
    const previous = adb(device, ['shell', 'settings', 'get', 'system', 'font_scale']);
    let interrupted = false;
    // A handled signal does not end Node: stop Maestro and let the finally
    // below restore the font scale.
    const onSignal = () => {
      interrupted = true;
      running?.kill();
    };
    console.log(`device-pass: font_scale ${previous} -> ${options.fontScale}`);
    // Outside the try: when the phone refuses the change, nothing needs restoring.
    adb(device, ['shell', 'settings', 'put', 'system', 'font_scale', options.fontScale]);
    for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
    try {
      failed = (await runMaestro(device, largeText)) !== 0 || failed;
    } finally {
      // "null" is a phone that never had the setting: delete it rather than write a value.
      if (previous === 'null' || previous === '') {
        adb(device, ['shell', 'settings', 'delete', 'system', 'font_scale']);
      } else {
        adb(device, ['shell', 'settings', 'put', 'system', 'font_scale', previous]);
      }
      console.log(
        `device-pass: font_scale restored to ${adb(device, ['shell', 'settings', 'get', 'system', 'font_scale'])}`,
      );
      for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
    }
    if (interrupted) failed = true;
  }

  process.exit(failed ? 1 : 0);
}

await main().catch(error => fail(error.message));
