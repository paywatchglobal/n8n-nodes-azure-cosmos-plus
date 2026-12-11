# Changelog

## 0.3.0

- **Paywatch Workload Identity** credential (`paywatchWorkloadIdentityApi`): the AKS pod's workload identity, narrowed to one `n8n_*` identity. A token is only issued to a workflow the Terraform-generated identity registry (`PAYWATCH_N8N_IDENTITY_BINDINGS_FILE`) binds to that identity, for the Cosmos accounts granted to it, with the Cosmos token scope only.
- Once the registry is configured, the App Identity credential refuses its Workload Identity and Managed Identity modes (a free-text client ID could otherwise borrow a workflow's identity). Certificate mode is unchanged.
- The registry code (`nodes/shared/`) is shared with `@paywatchglobal/n8n-nodes-azure-storage-plus` 0.4.0, which also reads Blob Storage grants from it.
