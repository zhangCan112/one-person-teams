import type { ConnectionInfo, ConnectionStatus, IntegrationInfo } from "@opencode/client/promise"

export type ProviderAccount = Extract<ConnectionInfo, { type: "credential" }>

export function providerAccounts(integration: IntegrationInfo | undefined) {
  return integration?.connections.filter((connection): connection is ProviderAccount => connection.type === "credential") ?? []
}

export function activeProviderAccount(integration: IntegrationInfo | undefined) {
  return providerAccounts(integration)[0]
}

/** The integration-level sign-in prompt the server reports, when its identity needs a login. */
export function integrationSignIn(integration: IntegrationInfo | undefined): ConnectionStatus | undefined {
  const status = integration?.experimental?.status

  return status?.status === "needs_auth" ? status : undefined
}
