import type { ICredentialType, INodeProperties } from 'n8n-workflow';

/**
 * Paywatch Workload Identity: the n8n pod's AKS workload identity, narrowed to one workflow
 * identity (n8n_*).
 *
 * This credential holds no secret and no client ID. It only names the identity; the client ID,
 * the workflows allowed to use it and the resources it may reach come from the identity registry
 * that Terraform generates and the n8n pods mount (PAYWATCH_N8N_IDENTITY_BINDINGS_FILE). The node
 * checks the running workflow against that registry before it asks Entra for a token.
 *
 * Deliberately there is no `authenticate` block: that keeps this credential out of the generic
 * HTTP Request node, which could not enforce the workflow binding.
 */
export class PaywatchWorkloadIdentityApi implements ICredentialType {
	icon = { light: 'file:cosmos.svg', dark: 'file:cosmos.dark.svg' } as const;
	name = 'paywatchWorkloadIdentityApi';
	displayName = 'Paywatch Workload Identity API';
	documentationUrl =
		'https://github.com/paywatchglobal/n8n-nodes-azure-cosmos-plus#paywatch-workload-identity';
	properties: INodeProperties[] = [
		{
			displayName:
				'No secrets are stored here. The identity only works in workflows it is bound to, and only for the resources granted to it in AKS-Terraform (managed_identities/manifest/n8n_access.tf). To bind a new workflow, add its ID there and apply.',
			name: 'notice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'Identity',
			name: 'identity',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'n8n_finopsxero',
			description:
				'Name of the n8n workflow identity (the managed identity / PostgreSQL role name)',
		},
	];
}
