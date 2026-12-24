import { requireProjectHubVaultSession, requireVaultRead, requireVaultWrite } from "../vaultAuth";

type HubCredentials = { vaultToken?: string; vaultSession?: string };

/** Enforce owner sessions and scoped service capabilities at each data boundary. */
export async function requireHubDataAccess(
  ctx: Parameters<typeof requireVaultRead>[0], credentials: HubCredentials, write: boolean,
): Promise<void> {
  if (credentials.vaultToken !== undefined && credentials.vaultSession !== undefined) {
    throw new Error("Provide exactly one Hub credential");
  }
  if (credentials.vaultSession !== undefined) {
    await requireProjectHubVaultSession(credentials.vaultSession);
  } else if (write) {
    await requireVaultWrite(ctx, { vaultToken: credentials.vaultToken }, ["project-hub"]);
  } else {
    await requireVaultRead(ctx, { vaultToken: credentials.vaultToken }, "project-hub");
  }
}
