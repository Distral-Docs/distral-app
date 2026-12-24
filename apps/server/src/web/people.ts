import type { AuthStore } from '../auth/store.js';

/**
 * Turns the identities stored with comments and activity (a sign-in subject, an OAuth client
 * id) into names people recognise. Lookups are cached for the life of one resolver, so make a
 * new one per request.
 */
export interface NameResolver {
  /** The user's display name, else their email, else the subject itself. */
  userName(subject: string): string;
  /** The connected app's registered name, else the access token's label, else the client id. */
  clientName(clientId: string): string;
}

export function createNameResolver(authStore: AuthStore): NameResolver {
  const users = new Map<string, string>();
  const clients = new Map<string, string>();
  return {
    userName(subject) {
      if (!users.has(subject)) {
        const u = authStore.users.findBySubject(subject);
        users.set(subject, u?.display_name ?? u?.email ?? subject);
      }
      return users.get(subject)!;
    },
    clientName(clientId) {
      if (!clients.has(clientId)) {
        // Access tokens made without a registered client are named after their label (pat:<label>).
        const fallback = clientId.startsWith('pat:') ? clientId.slice(4) : clientId;
        clients.set(clientId, authStore.getClient(clientId)?.client_name ?? fallback);
      }
      return clients.get(clientId)!;
    },
  };
}

/** Adds `author_name` (and `author_client_name` for agents) to a comment for display. */
export function withAuthorNames<T extends { author: string; author_client: string | null }>(
  comment: T,
  names: NameResolver,
): T & { author_name: string; author_client_name: string | null } {
  return {
    ...comment,
    author_name: names.userName(comment.author),
    author_client_name: comment.author_client ? names.clientName(comment.author_client) : null,
  };
}
