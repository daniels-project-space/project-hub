import { requireExplicitHubDataCapability, requireProjectHubVaultSession } from "../vaultAuth";

type HubCredentials = { vaultToken?: string; vaultSession?: string };

/** Enforce owner sessions and scoped service capabilities at each data boundary. */
export async function requireHubDataAccess(
  ctx: Parameters<typeof requireExplicitHubDataCapability>[0], credentials: HubCredentials, write: boolean,
): Promise<void> {
  if (credentials.vaultToken !== undefined && credentials.vaultSession !== undefined) {
    throw new Error("Provide exactly one Hub credential");
  }
  if (credentials.vaultSession !== undefined) {
    await requireProjectHubVaultSession(credentials.vaultSession);
  } else {
    await requireExplicitHubDataCapability(ctx, { vaultToken: credentials.vaultToken }, write);
  }
}
