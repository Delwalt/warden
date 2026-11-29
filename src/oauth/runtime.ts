import { catalogRegistry } from "../catalog/service";
import { CredentialRepository } from "../credentials/repository";
import { CredentialService } from "../credentials/service";
import { openDatabase } from "../db/client";
import { MemoryOAuthStateStore, OAuthFlow } from "./service";

export const stateStore = new MemoryOAuthStateStore();

export async function withOAuthFlow<T>(
  operation: (flow: OAuthFlow) => Promise<T> | T,
): Promise<T> {
  const { registry } = await catalogRegistry();
  const connection = openDatabase();
  try {
    return await operation(
      new OAuthFlow({
        registry,
        credentials: new CredentialService(
          new CredentialRepository(connection.database),
        ),
        stateStore,
      }),
    );
  } finally {
    connection.close();
  }
}
