import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const palette = `${pkg.name}@${pkg.version}`;
const read = async (side, file) => JSON.parse(await readFile(join(process.argv[2], side, palette, file), 'utf8'));
const pages = await read('public', 'site-pages.json');
const client = await read('public', 'manifest.json');
const server = await read('private', 'manifest.json');

const descriptor = client.entities.find(({ reference }) => reference.type === 'distribution');
for (const key of ['icon', 'cover']) {
  assert.ok(descriptor?.[key], `Missing catalog ${key}`);
  const shipped = await readFile(join(process.argv[2], 'public', palette, descriptor[key]));
  assert.deepEqual(shipped, await readFile(new URL('../' + pkg.mosetta[key], import.meta.url)));
}

assert.equal(pages.palette, pkg.name);
assert.equal(pages.version, pkg.version);
assert.deepEqual(pages.entries.map(({ document }) => document.pattern).sort(),
  ['', '/catalog', '/events', '/metrics'].map((suffix) => '/workbench/telemetry' + suffix));
for (const { document } of pages.entries) {
  const [shell] = document.children;
  assert.equal(shell.reference, '@mosetta/editor@live/workbench/prefab');
  const [workspace] = shell.children;
  assert.equal(workspace.reference, palette + '/telemetryWorkspace');
  assert(client.entities.some(({ id }) => id === workspace.reference + '/component'));
}
const actions = server.entities.find(({ id }) => id === palette + '/telemetryWorkspace/server').offers.actions;
assert.deepEqual(actions.find(({ name }) => name === 'entityBadges').provides, ['mosetta.entity-badges']);
const results = actions.find(({ name }) => name === 'experimentResults');
assert.deepEqual(results.provides, ['mosetta.experiment-results']);
assert.equal(results.readOnly, true);
assert.deepEqual(results.capabilities, ['host.outbound']);
assert.equal(results.input.additionalProperties, false);
assert(!('projectId' in results.input.properties));
assert.deepEqual(client.entities.filter(({ extendsSlot }) => extendsSlot).map(({ extendsSlot }) => extendsSlot.target).sort(),
  ['workbench.home.banners', 'workbench.sidebar.links']);
const tools = actions.filter(({ mcp }) => mcp);
assert.deepEqual(tools.map(({ mcp }) => mcp.name).sort(),
  ['list_dashboards', 'lookup_trace', 'save_dashboard', 'site_health', 'telemetry_query', 'telemetry_schema']);
for (const { mcp, input, capabilities } of tools) {
  assert.deepEqual(capabilities, ['host.outbound']);
  assert.equal(input.type, 'object');
  assert.equal(input.additionalProperties, false);
  assert(!('site' in input.properties));
  assert.equal(mcp.readOnly, mcp.name !== 'save_dashboard');
  assert(mcp.description.trim());
}
assert.equal(tools.find(({ mcp }) => mcp.name === 'telemetry_query').input.properties.queries.maxItems, 12);
// Exercise the emitted isolate, including DI and the host callback.
const bundle = pathToFileURL(join(process.argv[2], 'private', palette, 'telemetryWorkspace/telemetryWorkspace.server.mjs'));
const { default: side } = await import(bundle.href);
const origin = 'https://project.invalid';
const name = tools.find(({ mcp }) => mcp.name === 'telemetry_schema').name;
const result = await side.fetch(new Request(`${origin}/api/server-action/${palette}/telemetryWorkspace/server/${name}`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-mosetta-project-access': JSON.stringify({ projectId: 'shop', scopeIds: ['common'] }),
    'x-mosetta-identity': JSON.stringify({ may: [{ projectId: 'shop', permission: 'content.read', scopeId: '*' }] }),
  },
  body: '{}',
}), {
  CALLER_OUTBOUND: {
    async fetch(request) {
      assert.equal(request.url, origin + '/__mosetta__/bindings/collector/schema');
      assert.equal(request.method, 'GET');
      return Response.json({ fields: ['name'] });
    },
  },
});
assert.equal(result.status, 200);
assert.deepEqual(await result.json(), { fields: ['name'] });
console.log(`${palette} passed. ${pages.entries.length} managed pages and ${tools.length} MCP tools.`);
