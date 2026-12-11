// Run with: npm run build && npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const wi = require('../dist/nodes/shared/workloadIdentity.js');
const {
	CosmosClientFactory,
	getAppTokenCredential,
} = require('../dist/nodes/AzureCosmosPlus/client.js');

const TENANT = '00000000-0000-4000-8000-0000000000aa';
const CLIENT_A = '11111111-1111-1111-1111-111111111111';
const CLIENT_B = '22222222-2222-2222-2222-222222222222';
const MY = 'https://contoso-main.documents.azure.com:443/';
const PH = 'https://contoso-regional.documents.azure.com:443/';

const registry = () => ({
	version: 1,
	tenantId: TENANT,
	identities: {
		'invoice-sync': {
			clientId: CLIENT_A,
			workflowIds: ['wfInvoiceSync01'],
			cosmos: { endpoints: [MY] },
		},
		'ops-recon': {
			clientId: CLIENT_B,
			workflowIds: ['wfMulti00000001', 'wfMulti00000002'],
			cosmos: { endpoints: [MY, PH] },
		},
		'pg-only': {
			clientId: '33333333-3333-3333-3333-333333333333',
			workflowIds: ['wfPgOnly0000001'],
		},
	},
});

function writeRegistry(value) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-identity-'));
	const file = path.join(dir, 'bindings.json');
	fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
	return file;
}

function withEnv(vars, fn) {
	const prev = {};
	for (const [k, v] of Object.entries(vars)) {
		prev[k] = process.env[k];
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	const restore = () => {
		for (const [k, v] of Object.entries(prev)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	};
	try {
		const out = fn();
		if (out && typeof out.then === 'function') return out.finally(restore);
		restore();
		return out;
	} catch (e) {
		restore();
		throw e;
	}
}

const ctxFor = (identity, workflowId) => ({
	getCredentials: async (name) => {
		assert.equal(name, 'paywatchWorkloadIdentityApi');
		return { identity };
	},
	getWorkflow: () => ({ id: workflowId, active: true }),
});

// ---- registry validation ---------------------------------------------------------------

test('parseRegistry accepts a valid registry', () => {
	const r = wi.parseRegistry(registry());
	assert.equal(r.identities['invoice-sync'].clientId, CLIENT_A);
	assert.deepEqual(r.identities['ops-recon'].cosmos.endpoints, [MY, PH]);
	assert.equal(r.identities['pg-only'].cosmos, undefined);
});

test('parseRegistry rejects malformed or ambiguous registries', () => {
	const bad = (mutate, re) => {
		const r = registry();
		mutate(r);
		assert.throws(() => wi.parseRegistry(r), re);
	};
	bad((r) => (r.version = 2), /version/);
	bad((r) => (r.tenantId = 'not-a-uuid'), /tenantId/);
	bad((r) => (r.identities['_hidden'] = r.identities['invoice-sync']), /Invalid identity name/);
	bad((r) => (r.identities['invoice-sync'].clientId = 'abc'), /invalid clientId/);
	bad((r) => (r.identities['invoice-sync'].workflowIds = []), /at least one workflow/);
	bad((r) => (r.identities['invoice-sync'].workflowIds = ['../etc']), /invalid workflow ID/);
	bad((r) => r.identities['ops-recon'].workflowIds.push('wfInvoiceSync01'), /bound to both/);
	bad((r) => (r.identities['invoice-sync'].cosmos = { endpoints: [] }), /non-empty/);
	bad(
		(r) => (r.identities['invoice-sync'].cosmos = { endpoints: ['https://evil.example.com:443/'] }),
		/invalid Cosmos DB entry/,
	);
	assert.throws(() => wi.parseRegistry(null), /not a JSON object/);
});

// ---- authorization ---------------------------------------------------------------------

test('authorize only allows bound workflows and granted resources', () => {
	const r = wi.parseRegistry(registry());
	const ok = wi.authorize(r, 'invoice-sync', 'wfInvoiceSync01', 'cosmos');
	assert.equal(ok.clientId, CLIENT_A);
	assert.equal(ok.tenantId, TENANT);
	assert.throws(() => wi.authorize(r, 'invoice-sync', 'someOtherWf0001', 'cosmos'), /not bound/);
	assert.throws(() => wi.authorize(r, 'invoice-sync', undefined, 'cosmos'), /saved workflow/);
	assert.throws(() => wi.authorize(r, 'invoice-sync', '', 'cosmos'), /saved workflow/);
	assert.throws(
		() => wi.authorize(r, 'missing-identity', 'wfInvoiceSync01', 'cosmos'),
		/not in this instance/,
	);
	assert.throws(
		() => wi.authorize(r, CLIENT_A, 'wfInvoiceSync01', 'cosmos'),
		/not a valid identity name|not in this instance.s identity registry/,
	);
	assert.throws(
		() => wi.authorize(r, 'pg-only', 'wfPgOnly0000001', 'cosmos'),
		/no Cosmos DB access/,
	);
	// Object prototype keys are not identities.
	assert.throws(
		() => wi.authorize(r, 'constructor', 'wfInvoiceSync01', 'cosmos'),
		/not in this instance/,
	);
});

test('ScopedTokenCredential refuses scopes it was not built for', async () => {
	const calls = [];
	const inner = {
		getToken: async (scopes) => (calls.push(scopes), { token: 't', expiresOnTimestamp: 0 }),
	};
	const c = new wi.ScopedTokenCredential(inner, [wi.COSMOS_SCOPE], 'invoice-sync');
	assert.equal((await c.getToken(wi.COSMOS_SCOPE)).token, 't');
	await assert.rejects(c.getToken('https://graph.microsoft.com/.default'), /may not request/);
	await assert.rejects(
		c.getToken([wi.COSMOS_SCOPE, 'https://storage.azure.com/.default']),
		/may not request/,
	);
	await assert.rejects(c.getToken([]), /may not request/);
	assert.deepEqual(calls, [[wi.COSMOS_SCOPE]]);
});

// ---- registry loading ------------------------------------------------------------------

test('loadRegistry requires the env var and a valid file, and reloads on change', () => {
	withEnv({ [wi.BINDINGS_FILE_ENV]: undefined }, () => {
		assert.throws(() => wi.loadRegistry(), /not configured/);
	});
	assert.throws(() => wi.loadRegistry('/nonexistent/bindings.json'), /cannot be read/);
	assert.throws(() => wi.loadRegistry(writeRegistry('{nope')), /not valid JSON/);

	const file = writeRegistry(registry());
	assert.equal(wi.loadRegistry(file).identities['invoice-sync'].clientId, CLIENT_A);
	const changed = registry();
	delete changed.identities['invoice-sync'];
	fs.writeFileSync(file, JSON.stringify(changed, null, 2));
	assert.equal(wi.loadRegistry(file).identities['invoice-sync'], undefined);
});

// ---- Cosmos node integration -----------------------------------------------------------

test('Cosmos factory: bound workflow gets only its granted accounts', async () => {
	const file = writeRegistry(registry());
	await withEnv(
		{
			[wi.BINDINGS_FILE_ENV]: file,
			AZURE_FEDERATED_TOKEN_FILE: '/var/run/secrets/azure/tokens/azure-identity-token',
		},
		async () => {
			const single = await CosmosClientFactory.create(
				ctxFor('invoice-sync', 'wfInvoiceSync01'),
				'workloadIdentity',
			);
			assert.equal(single.resolveEndpoint(''), MY); // single grant is the default
			assert.equal((await single.get('contoso-main')).endpoint, MY);
			assert.throws(
				() => single.resolveEndpoint('contoso-regional'),
				/Allowed Endpoints/,
			);

			const multi = await CosmosClientFactory.create(
				ctxFor('ops-recon', 'wfMulti00000002'),
				'workloadIdentity',
			);
			assert.throws(() => multi.resolveEndpoint(''), /No endpoint/); // must pick one explicitly
			assert.equal(multi.resolveEndpoint('contoso-regional'), PH);
			assert.throws(
				() => multi.resolveEndpoint('https://evil.documents.azure.com'),
				/Allowed Endpoints/,
			);
		},
	);
});

test('Cosmos factory: unbound workflow or unknown identity gets nothing', async () => {
	const file = writeRegistry(registry());
	await withEnv({ [wi.BINDINGS_FILE_ENV]: file }, async () => {
		await assert.rejects(
			CosmosClientFactory.create(ctxFor('invoice-sync', 'attackerWf00001'), 'workloadIdentity'),
			/not bound/,
		);
		await assert.rejects(
			CosmosClientFactory.create(ctxFor('nope', 'wfInvoiceSync01'), 'workloadIdentity'),
			/not in this instance/,
		);
	});
	await withEnv({ [wi.BINDINGS_FILE_ENV]: undefined }, async () => {
		await assert.rejects(
			CosmosClientFactory.create(ctxFor('invoice-sync', 'wfInvoiceSync01'), 'workloadIdentity'),
			/not configured/,
		);
	});
});

test('legacy App Identity credential cannot pick pod identities once a registry exists', () => {
	const file = writeRegistry(registry());
	withEnv({ [wi.BINDINGS_FILE_ENV]: file, AZURE_FEDERATED_TOKEN_FILE: '/tmp/token' }, () => {
		for (const identityType of ['workloadIdentity', 'managedIdentity']) {
			assert.throws(
				() =>
					getAppTokenCredential({
						identityType,
						tenantId: TENANT,
						clientId: `${CLIENT_A}-${identityType}`,
					}),
				/Workload Identity \(Workflow-Bound\)/,
			);
		}
	});
	withEnv({ [wi.BINDINGS_FILE_ENV]: undefined }, () => {
		// Unchanged behaviour on instances without a registry.
		assert.ok(getAppTokenCredential({ identityType: 'managedIdentity', clientId: 'legacy-mi' }));
	});
});
