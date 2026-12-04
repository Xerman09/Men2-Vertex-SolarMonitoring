#!/usr/bin/env node
/**
 * Read-only probe for the Solarman / SolarTouch cloud (provider #2, alongside DeyeCloud).
 *
 * Purpose: prove the connection and dump the fleet. It performs logins and GET-style reads only —
 * it never writes settings, never commands a device and never touches DSM's database.
 *
 * Usage:
 *   npm run probe:solarman                 # uses .env.local
 *   node --env-file-if-exists=.env.local scripts/probe-solarman.mjs --json
 *
 * Environment:
 *   SOLARMAN_BASE_URL    default https://www.cloudinverter.net
 *   SOLARMAN_USERNAMES   comma separated list (preferred)
 *   SOLARMAN_USERNAME    single account fallback
 *   SOLARMAN_PASSWORD    shared password for the fleet
 *
 * Exit codes: 0 ok, 1 missing configuration, 2 one or more accounts failed.
 */
import { SolarmanClient } from '../src/lib/solarman-client.ts';

const baseUrl = process.env.SOLARMAN_BASE_URL || undefined;
const password = process.env.SOLARMAN_PASSWORD;
const usernames = (process.env.SOLARMAN_USERNAMES || process.env.SOLARMAN_USERNAME || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const asJson = process.argv.includes('--json');

if (!password || usernames.length === 0) {
  console.error('Missing configuration. Set SOLARMAN_PASSWORD and SOLARMAN_USERNAMES (or SOLARMAN_USERNAME).');
  process.exit(1);
}

const client = new SolarmanClient({ baseUrl });
const rows = [];
let failures = 0;

for (const username of usernames) {
  try {
    await client.login(username, password);
    const plants = await client.listPlants(username);
    if (plants.length === 0) {
      rows.push({ username, plant: null, devices: [] });
      continue;
    }
    for (const plant of plants) {
      const devices = await client.listDevices(username, plant.id);
      rows.push({ username, plant, devices });
    }
  } catch (error) {
    failures += 1;
    rows.push({ username, error: error instanceof Error ? error.message : String(error) });
  }
}

if (asJson) {
  console.log(JSON.stringify({ capturedAt: new Date().toISOString(), rows }, null, 2));
} else {
  const header = ['account', 'plant id', 'plant', 'device sn', 'model', 'st', 'today kWh', 'power W', 'total kWh'];
  const body = [];
  for (const row of rows) {
    if (row.error) {
      body.push([row.username, 'ERROR', row.error.slice(0, 80), '', '', '', '', '', '']);
      continue;
    }
    if (!row.plant) {
      body.push([row.username, '(no plants)', '', '', '', '', '', '', '']);
      continue;
    }
    if (row.devices.length === 0) {
      body.push([row.username, row.plant.id, row.plant.name, '(no devices)', '', '', '', '', '']);
      continue;
    }
    for (const device of row.devices) {
      body.push([
        row.username,
        row.plant.id,
        row.plant.name,
        device.sn,
        device.model,
        String(device.status),
        device.todayKwh ?? '-',
        device.outputPowerW ?? '-',
        device.totalKwh ?? '-',
      ]);
    }
  }
  const widths = header.map((title, index) =>
    Math.max(title.length, ...body.map((line) => String(line[index] ?? '').length)),
  );
  const format = (line) => line.map((cell, index) => String(cell ?? '').padEnd(widths[index])).join('  ');
  console.log(format(header));
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const line of body) console.log(format(line));
  console.log(`\n${rows.filter((row) => !row.error).length}/${rows.length} accounts ok, ${failures} failed`);
}

process.exit(failures > 0 ? 2 : 0);
