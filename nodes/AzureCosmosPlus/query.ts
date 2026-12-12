import type { Container, FeedOptions, FeedResponse, RetryOptions, SqlQuerySpec } from '@azure/cosmos';
import { PriorityLevel } from '@azure/cosmos';
import { sleepWithAbort } from 'n8n-workflow';

export interface SelectOptions {
	excludeVectorFields?: boolean;
	vectorFieldNames?: string;
	priorityLevel?: '' | 'High' | 'Low';
	throughputBucket?: number;
	maxThrottleRetries?: number;
	maxThrottleWaitSeconds?: number;
}

export interface PageRequest {
	continuationToken?: string;
	pageSize: number;
	maxPages: number;
	targetRuPerSecond: number;
	stopWhenThrottled: boolean;
}

type Doc = Record<string, unknown>;

export interface PageResult {
	documents: Doc[];
	count: number;
	/** Token for the first unread page; null once the query is exhausted. */
	continuationToken: string | null;
	hasMoreResults: boolean;
	pages: number;
	requestCharge: number;
	/** 429 responses the SDK retried while reading these pages. */
	throttledRetries: number;
	/** True when a page was throttled past the SDK's retries and reading stopped early. */
	throttled: boolean;
	throttleMessage: string | null;
	pausedMs: number;
	durationMs: number;
}

/** Request options shared by every query request of a Select. */
export function buildFeedOptions(options: SelectOptions): FeedOptions {
	const feed: FeedOptions = {};
	if (options.priorityLevel === 'Low') feed.priorityLevel = PriorityLevel.Low;
	else if (options.priorityLevel === 'High') feed.priorityLevel = PriorityLevel.High;
	if (options.throughputBucket && options.throughputBucket > 0) {
		feed.throughputBucket = options.throughputBucket;
	}
	return feed;
}

/** Client-wide retry policy for throttled (429) requests; undefined keeps the SDK defaults. */
export function buildRetryOptions(options: SelectOptions | undefined): RetryOptions | undefined {
	if (!options) return undefined;
	const retry: RetryOptions = {};
	if (typeof options.maxThrottleRetries === 'number') {
		retry.maxRetryAttemptCount = options.maxThrottleRetries;
	}
	if (typeof options.maxThrottleWaitSeconds === 'number') {
		retry.maxWaitTimeInSeconds = options.maxThrottleWaitSeconds;
	}
	return Object.keys(retry).length > 0 ? retry : undefined;
}

export function vectorFieldStripper(options: SelectOptions): (doc: Doc) => Doc {
	if (!options.excludeVectorFields) return (doc) => doc;
	const fields = (options.vectorFieldNames || 'vector,embedding,embeddings')
		.split(',')
		.map((f) => f.trim())
		.filter((f) => f.length > 0);
	return (doc) => {
		const copy = { ...doc };
		for (const field of fields) delete copy[field];
		return copy;
	};
}

function throttledRetriesOf(response: FeedResponse<unknown>): number {
	const attempts =
		response.diagnostics?.clientSideRequestStatistics?.retryDiagnostics?.failedAttempts ?? [];
	return attempts.filter((a) => a.statusCode === 429).length;
}

function isThrottle(error: unknown): boolean {
	const e = error as { code?: number | string; statusCode?: number };
	return e?.code === 429 || e?.code === '429' || e?.statusCode === 429;
}

/**
 * Read up to `maxPages` pages of a query from a continuation token, pacing to `targetRuPerSecond`
 * from the RU charge Cosmos reports for each page.
 *
 * The pause after a page is `charge / target` minus the time the page took, so one call, and
 * back-to-back calls, average at most the target. If a page is throttled past the SDK's retries
 * and `stopWhenThrottled` is set, the pages read so far are returned with `throttled: true` and
 * the continuation token of the first unread page, so the caller can back off and resume.
 */
export async function readPages(
	container: Pick<Container, 'items'>,
	query: SqlQuerySpec,
	feedOptions: FeedOptions,
	request: PageRequest,
	signal?: AbortSignal,
	now: () => number = Date.now,
	sleep: (ms: number, signal?: AbortSignal) => Promise<void> = sleepWithAbort,
): Promise<PageResult> {
	const started = now();
	const pageSize = Math.max(1, Math.floor(request.pageSize || 100));
	const maxPages = Math.max(1, Math.floor(request.maxPages || 1));
	const target = Math.max(0, request.targetRuPerSecond || 0);

	const iterator = container.items.query<Doc>(query, {
		...feedOptions,
		maxItemCount: pageSize,
		continuationToken: request.continuationToken?.trim() || undefined,
	});

	const documents: Doc[] = [];
	let continuationToken: string | null = request.continuationToken?.trim() || null;
	let hasMoreResults = true;
	let pages = 0;
	let requestCharge = 0;
	let throttledRetries = 0;
	let throttled = false;
	let throttleMessage: string | null = null;
	let pausedMs = 0;

	while (pages < maxPages && hasMoreResults) {
		if (signal?.aborted) break;
		const pageStarted = now();
		let response: FeedResponse<Doc>;
		try {
			response = await iterator.fetchNext();
		} catch (error) {
			if (request.stopWhenThrottled && isThrottle(error)) {
				throttled = true;
				throttleMessage = (error as Error).message ?? 'Request rate is large (429)';
				break;
			}
			throw error;
		}
		pages++;
		const charge = Number(response.requestCharge) || 0;
		requestCharge += charge;
		throttledRetries += throttledRetriesOf(response);
		documents.push(...(response.resources ?? []));
		hasMoreResults = iterator.hasMoreResults();
		continuationToken = hasMoreResults ? response.continuationToken || null : null;

		if (target > 0 && hasMoreResults) {
			const waitMs = Math.round((charge / target) * 1000 - (now() - pageStarted));
			if (waitMs > 0) {
				await sleep(waitMs, signal);
				pausedMs += waitMs;
			}
		}
	}

	if (pages > 0 && hasMoreResults && !continuationToken) {
		// Some query shapes (e.g. cross-partition ORDER BY without TOP) can't be resumed from a token.
		// Stopping here would silently drop the rest of the results.
		throw new Error(
			'The query has more results but Cosmos returned no continuation token, so it cannot be read in pages. Simplify the query (e.g. no cross-partition ORDER BY / GROUP BY / DISTINCT) or use Return: All Results.',
		);
	}

	return {
		documents,
		count: documents.length,
		continuationToken,
		hasMoreResults,
		pages,
		requestCharge: Math.round(requestCharge * 100) / 100,
		throttledRetries,
		throttled,
		throttleMessage,
		pausedMs,
		durationMs: now() - started,
	};
}
