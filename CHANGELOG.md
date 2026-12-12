# Changelog

## 0.4.0

- **Select → Return: Pages (Continuation Token)** for backfills and large exports. Reads up to *Max Pages* of *Page Size* documents from a continuation token and outputs one item: `documents`, `count`, `continuationToken` (null when the query is exhausted), `hasMoreResults`, `pages`, `requestCharge`, `throttledRetries`, `throttled`, `throttleMessage`, `pausedMs`, `durationMs`.
- **Target RU/s**: pauses after each page by `charge / target` (minus the time the page took), so a call, and back-to-back calls, average at most the target.
- **Stop When Throttled** (default on): a page throttled past the SDK's retries returns the pages read so far with `throttled: true` and the token of the first unread page, instead of failing the item.
- Select options **Priority Level** (Low / High, priority-based execution), **Throughput Bucket**, **Max Throttle Retries** and **Max Throttle Wait (Seconds)** (client-wide 429 retry policy, read from the first item).
- Page mode refuses to stop mid-query when Cosmos returns no continuation token (e.g. cross-partition ORDER BY), instead of silently dropping results.
- *Return: All Results* is the default, so existing Select nodes behave as before.
- **Patch** operation: partial update by ID + partition key with up to 10 atomic operations (`set`, `add`, `replace`, `remove`, `incr`, `move`), an optional filter *Condition* and optional *If-Match ETag*. Operations are validated before the request; 412 and 404 get clear messages.

## 0.3.1

- Workload identity is now documented and labelled generically (**Workload Identity (Workflow-Bound)**); the credential type name `paywatchWorkloadIdentityApi` is unchanged, so saved credentials keep working.
- **Breaking for operators:** the registry path is read from `N8N_WORKLOAD_IDENTITY_REGISTRY_FILE` (was `PAYWATCH_N8N_IDENTITY_BINDINGS_FILE`). Set the new variable before upgrading.
- Identity names are no longer restricted to an `n8n_` prefix: any name matching `[A-Za-z0-9][A-Za-z0-9_.-]{0,127}`.
- The registry accepts `mail` grants (`{ "mailboxes": [...] }`) for mail nodes; this package ignores them.
- Error messages no longer include the registry file path.
- README: security model for workload identity.
- Tests use placeholder data only.

## 0.3.0

- **Paywatch Workload Identity** credential (`paywatchWorkloadIdentityApi`): the n8n pod's workload identity, narrowed to one identity from the identity registry. A token is only issued to a workflow the identity registry binds to that identity, for the Cosmos accounts granted to it, with the Cosmos token scope only.
- Once the registry is configured, the App Identity credential refuses its Workload Identity and Managed Identity modes (a free-text client ID could otherwise borrow a workflow's identity). Certificate mode is unchanged.
- The registry code (`nodes/shared/`) is shared with `@paywatchglobal/n8n-nodes-azure-storage-plus` 0.4.0, which also reads Blob Storage grants from it.
