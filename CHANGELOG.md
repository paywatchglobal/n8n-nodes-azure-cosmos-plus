# Changelog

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
