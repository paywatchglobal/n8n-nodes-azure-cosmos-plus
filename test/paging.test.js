// Run with: npm run build && npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const cosmos = require('@azure/cosmos');
const {
	readPages,
	buildFeedOptions,
	buildRetryOptions,
} = require('../dist/nodes/AzureCosmosPlus/query.js');
const { CosmosClientFactory } = require('../dist/nodes/AzureCosmosPlus/client.js');
const { AzureCosmosPlus } = require('../dist/nodes/AzureCosmosPlus/AzureCosmosPlus.node.js');

const MY = 'https://cosmos-app-my.documents.azure.com:443/';

/**
 * A fake query iterator over `pages`. Each page is { docs, charge, retries429?, throw429? }.
 * Tokens are 't<n>' = "next unread page is n". Records the options the query was opened with.
 */
function fakeContainer(pages, { tokens = true } = {}) {
	const opened = [];
	return {
		opened,
		items: {
			query: (spec, options) => {
				opened.push({ spec, options });
				let next = options?.continuationToken ? Number(options.continuationToken.slice(1)) : 0;
				return {
					hasMoreResults: () => next < pages.length,
					fetchNext: async () => {
						const p = pages[next];
						if (p.throw429) {
							const e = new Error('Request rate is large');
							e.code = 429;
							throw e;
						}
						next++;
						return {
							resources: p.docs,
							requestCharge: p.charge,
							continuationToken: tokens && next < pages.length ? `t${next}` : undefined,
							diagnostics: {
								clientSideRequestStatistics: {
									retryDiagnostics: {
										failedAttempts: Array.from({ length: p.retries429 ?? 0 }, () => ({
											statusCode: 429,
										})),
									},
								},
							},
						};
					},
				};
			},
		},
	};
}

/** A clock that only moves when the code sleeps (or a page "takes" time). */
function fakeClock() {
	let t = 0;
	const sleeps = [];
	return {
		sleeps,
		now: () => t,
		advance: (ms) => {
			t += ms;
		},
		sleep: async (ms) => {
			sleeps.push(ms);
			t += ms;
		},
	};
}

const page = (n, charge = 100, extra = {}) => ({
	docs: Array.from({ length: n }, (_, i) => ({ id: `d${i}` })),
	charge,
	...extra,
});

const req = (over = {}) => ({
	pageSize: 100,
	maxPages: 1,
	targetRuPerSecond: 0,
	stopWhenThrottled: true,
	...over,
});

test('reads up to maxPages and returns the token of the first unread page', async () => {
	const c = fakeContainer([page(2), page(2), page(2)]);
	const clock = fakeClock();
	const r = await readPages(c, { query: 'SELECT * FROM c' }, {}, req({ maxPages: 2 }), undefined, clock.now, clock.sleep);
	assert.equal(r.count, 4);
	assert.equal(r.pages, 2);
	assert.equal(r.continuationToken, 't2');
	assert.equal(r.hasMoreResults, true);
	assert.equal(r.requestCharge, 200);
	assert.equal(c.opened[0].options.maxItemCount, 100);
	assert.equal(c.opened[0].options.continuationToken, undefined);
});

test('resumes from a continuation token and reports the end of the query', async () => {
	const c = fakeContainer([page(2), page(2), page(1)]);
	const clock = fakeClock();
	const r = await readPages(c, { query: 'q' }, {}, req({ continuationToken: 't2', maxPages: 5 }), undefined, clock.now, clock.sleep);
	assert.equal(c.opened[0].options.continuationToken, 't2');
	assert.equal(r.count, 1);
	assert.equal(r.pages, 1);
	assert.equal(r.continuationToken, null);
	assert.equal(r.hasMoreResults, false);
});

test('paces to the target RU/s from each page charge, net of the time the page took', async () => {
	const c = fakeContainer([page(1, 500), page(1, 250), page(1, 100), page(1, 100)]);
	const clock = fakeClock();
	// Each fetch "takes" 100 ms.
	const items = c.items;
	const origQuery = items.query;
	items.query = (spec, options) => {
		const it = origQuery(spec, options);
		const f = it.fetchNext;
		it.fetchNext = async () => {
			clock.advance(100);
			return f();
		};
		return it;
	};
	const r = await readPages(c, { query: 'q' }, {}, req({ maxPages: 3, targetRuPerSecond: 500 }), undefined, clock.now, clock.sleep);
	// 500 RU @ 500 RU/s = 1000 ms - 100 ms; 250 RU = 500 - 100; 100 RU = 200 - 100.
	assert.deepEqual(clock.sleeps, [900, 400, 100]);
	assert.equal(r.pausedMs, 1400);
	// Average over the call is at most the target.
	assert.ok(r.requestCharge / (r.durationMs / 1000) <= 500);
});

test('does not pause after the last page of the query', async () => {
	const c = fakeContainer([page(1, 1000)]);
	const clock = fakeClock();
	const r = await readPages(c, { query: 'q' }, {}, req({ maxPages: 3, targetRuPerSecond: 100 }), undefined, clock.now, clock.sleep);
	assert.deepEqual(clock.sleeps, []);
	assert.equal(r.hasMoreResults, false);
});

test('a page throttled past the SDK retries stops early and keeps the resume token', async () => {
	const c = fakeContainer([page(2, 10), page(2, 10, { throw429: true }), page(2, 10)]);
	const clock = fakeClock();
	const r = await readPages(c, { query: 'q' }, {}, req({ maxPages: 3 }), undefined, clock.now, clock.sleep);
	assert.equal(r.throttled, true);
	assert.match(r.throttleMessage, /rate is large/);
	assert.equal(r.count, 2);
	assert.equal(r.continuationToken, 't1');
	assert.equal(r.hasMoreResults, true);
});

test('throttled on the first page returns no documents and the incoming token', async () => {
	const c = fakeContainer([page(2), page(2, 10, { throw429: true })]);
	const clock = fakeClock();
	const r = await readPages(c, { query: 'q' }, {}, req({ continuationToken: 't1' }), undefined, clock.now, clock.sleep);
	assert.equal(r.throttled, true);
	assert.equal(r.count, 0);
	assert.equal(r.pages, 0);
	assert.equal(r.continuationToken, 't1');
});

test('a throttled page is an error when stopWhenThrottled is off', async () => {
	const c = fakeContainer([page(2, 10, { throw429: true })]);
	const clock = fakeClock();
	await assert.rejects(
		readPages(c, { query: 'q' }, {}, req({ stopWhenThrottled: false }), undefined, clock.now, clock.sleep),
		/rate is large/,
	);
});

test('counts 429s the SDK retried', async () => {
	const c = fakeContainer([page(1, 10, { retries429: 2 }), page(1, 10, { retries429: 1 }), page(1)]);
	const clock = fakeClock();
	const r = await readPages(c, { query: 'q' }, {}, req({ maxPages: 2 }), undefined, clock.now, clock.sleep);
	assert.equal(r.throttledRetries, 3);
	assert.equal(r.throttled, false);
});

test('refuses to stop mid-query when Cosmos gives no continuation token', async () => {
	const c = fakeContainer([page(1), page(1)], { tokens: false });
	const clock = fakeClock();
	await assert.rejects(
		readPages(c, { query: 'q' }, {}, req({ maxPages: 1 }), undefined, clock.now, clock.sleep),
		/no continuation token/,
	);
});

test('stops between pages when the execution is cancelled', async () => {
	const c = fakeContainer([page(1), page(1), page(1)]);
	const clock = fakeClock();
	const ac = new AbortController();
	const sleep = async (ms) => {
		await clock.sleep(ms);
		ac.abort();
	};
	const r = await readPages(c, { query: 'q' }, {}, req({ maxPages: 3, targetRuPerSecond: 100 }), ac.signal, clock.now, sleep);
	assert.equal(r.pages, 1);
	assert.equal(r.continuationToken, 't1');
});

test('feed options carry priority level and throughput bucket', () => {
	assert.deepEqual(buildFeedOptions({}), {});
	assert.deepEqual(buildFeedOptions({ priorityLevel: '' }), {});
	assert.equal(buildFeedOptions({ priorityLevel: 'Low' }).priorityLevel, cosmos.PriorityLevel.Low);
	assert.equal(buildFeedOptions({ priorityLevel: 'High' }).priorityLevel, cosmos.PriorityLevel.High);
	assert.equal(buildFeedOptions({ throughputBucket: 2 }).throughputBucket, 2);
	assert.equal(buildFeedOptions({ throughputBucket: 0 }).throughputBucket, undefined);
});

test('retry options map to the SDK throttle policy', () => {
	assert.equal(buildRetryOptions(undefined), undefined);
	assert.equal(buildRetryOptions({}), undefined);
	assert.deepEqual(buildRetryOptions({ maxThrottleRetries: 3, maxThrottleWaitSeconds: 10 }), {
		maxRetryAttemptCount: 3,
		maxWaitTimeInSeconds: 10,
	});
});

test('factory passes the throttle retry policy to the client', async () => {
	const ctx = {
		getCredentials: async () => ({ endpoint: MY, key: Buffer.from('k').toString('base64') }),
	};
	const f = await CosmosClientFactory.create(ctx, 'masterKey', {
		retryOptions: { maxRetryAttemptCount: 2, maxWaitTimeInSeconds: 5 },
	});
	const { client } = await f.get('');
	const policy = client.clientContext.cosmosClientOptions.connectionPolicy;
	assert.equal(policy.retryOptions.maxRetryAttemptCount, 2);
	assert.equal(policy.retryOptions.maxWaitTimeInSeconds, 5);
});

// ---- execute(): page mode end to end with a fake backend ---------------------------------

test('select in page mode outputs one page item and sends low priority', async () => {
	const container = fakeContainer([page(2, 40), page(1, 20)]);
	const orig = cosmos.CosmosClient.prototype.database;
	cosmos.CosmosClient.prototype.database = () => ({ container: () => container });
	try {
		const params = {
			operation: 'select',
			databaseName: 'appdb',
			containerName: 'Transactions',
			sqlQuery: 'SELECT * FROM c WHERE c._ts >= @ws',
			queryParameters: '[{"name":"@ws","value":1}]',
			returnMode: 'page',
			continuationToken: '',
			pageSize: 2,
			maxPages: 5,
			targetRuPerSecond: 0,
			stopWhenThrottled: true,
			options: { priorityLevel: 'Low', maxThrottleRetries: 1 },
		};
		const ctx = {
			getInputData: () => [{ json: {} }],
			getNodeParameter: (name, _i, fallback) =>
				name === 'authenticationType' ? 'masterKey' : (params[name] ?? fallback),
			getCredentials: async () => ({ endpoint: MY, key: Buffer.from('k').toString('base64') }),
			getNode: () => ({ name: 'Cosmos', type: 'azureCosmosPlus', typeVersion: 1, parameters: {} }),
			getWorkflow: () => ({ id: 'wf' }),
			getExecutionCancelSignal: () => undefined,
			continueOnFail: () => false,
			logger: { info() {}, warn() {}, debug() {} },
		};
		const out = await new AzureCosmosPlus().execute.call(ctx);
		assert.equal(out[0].length, 1);
		const j = out[0][0].json;
		assert.equal(j.count, 3);
		assert.equal(j.pages, 2);
		assert.equal(j.requestCharge, 60);
		assert.equal(j.continuationToken, null);
		assert.equal(j.hasMoreResults, false);
		assert.equal(container.opened[0].options.priorityLevel, cosmos.PriorityLevel.Low);
		assert.equal(container.opened[0].options.maxItemCount, 2);
		assert.deepEqual(container.opened[0].spec.parameters, [{ name: '@ws', value: 1 }]);
	} finally {
		cosmos.CosmosClient.prototype.database = orig;
	}
});
