import type { PatchOperation } from '@azure/cosmos';

/** Cosmos DB accepts at most 10 operations in one patch request. */
export const MAX_PATCH_OPERATIONS = 10;

const OPS = new Set(['add', 'set', 'replace', 'remove', 'incr', 'move']);

/**
 * Validate the node's Patch Operations parameter (a JSON string or an already-parsed array)
 * before it reaches Cosmos, so a mistake fails with a readable message instead of a 400.
 */
export function parsePatchOperations(raw: unknown): PatchOperation[] {
	let value = raw;
	if (typeof value === 'string') {
		try {
			value = JSON.parse(value);
		} catch {
			throw new Error('Patch Operations must be a JSON array');
		}
	}
	if (!Array.isArray(value)) throw new Error('Patch Operations must be a JSON array');
	if (value.length === 0) throw new Error('Patch Operations is empty');
	if (value.length > MAX_PATCH_OPERATIONS) {
		throw new Error(
			`Patch Operations has ${value.length} operations; Cosmos DB allows at most ${MAX_PATCH_OPERATIONS}`,
		);
	}
	return value.map((o: unknown, i: number) => {
		const at = `Patch operation ${i + 1}`;
		if (!o || typeof o !== 'object') throw new Error(`${at} must be an object`);
		const { op, path, value: v, from } = o as Record<string, unknown>;
		if (typeof op !== 'string' || !OPS.has(op)) {
			throw new Error(`${at}: op must be one of ${[...OPS].join(', ')}`);
		}
		if (typeof path !== 'string' || !path.startsWith('/') || path === '/') {
			throw new Error(`${at}: path must start with / and name a property`);
		}
		if (op === 'remove') return { op, path } as PatchOperation;
		if (op === 'move') {
			if (typeof from !== 'string' || !from.startsWith('/')) {
				throw new Error(`${at}: move needs from, a path starting with /`);
			}
			return { op, from, path } as unknown as PatchOperation;
		}
		if (v === undefined) throw new Error(`${at}: ${op} needs a value`);
		if (op === 'incr' && (typeof v !== 'number' || !Number.isFinite(v))) {
			throw new Error(`${at}: incr needs a finite number value`);
		}
		return { op, path, value: v } as PatchOperation;
	});
}
