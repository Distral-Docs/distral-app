import type { ServerConfig } from '../config.js';
import type { AuthStore } from './store.js';

export type ConnectRelayMode = 'allow' | 'deny';

const SETTING_KEY = 'connect_relay';

/**
 * Whether this server lets Distral Connect, the relay behind https://mcp.distral.app, link
 * people's AI clients to it. The relay is an ordinary OAuth client; it is recognised by where
 * it sends people back to (CONNECT_RELAY_ORIGINS). On "deny" the server refuses its
 * registrations, sign-ins, token grants and access tokens, so existing links end at once.
 *
 * CONNECT_RELAY sets the default; an admin's choice in the web app overrides it.
 */
export class ConnectRelayPolicy {
  constructor(
    private readonly config: Pick<ServerConfig, 'connectRelay'>,
    private readonly store: AuthStore,
  ) {}

  get mode(): ConnectRelayMode {
    const stored = this.store.getSetting(SETTING_KEY)?.value;
    return stored === 'allow' || stored === 'deny' ? stored : this.config.connectRelay.mode;
  }

  describe(): { mode: ConnectRelayMode; source: 'admin' | 'default'; default: ConnectRelayMode; updated_at: string | null; origins: string[] } {
    const stored = this.store.getSetting(SETTING_KEY);
    const fromAdmin = stored?.value === 'allow' || stored?.value === 'deny';
    return {
      mode: this.mode,
      source: fromAdmin ? 'admin' : 'default',
      default: this.config.connectRelay.mode,
      updated_at: fromAdmin ? stored!.updated_at : null,
      origins: this.config.connectRelay.origins,
    };
  }

  /** Saves an admin's choice. Turning the relay off also revokes its refresh tokens. */
  set(mode: ConnectRelayMode, updatedBy: string | null): { revoked_refresh_tokens: number } {
    this.store.setSetting(SETTING_KEY, mode, updatedBy);
    if (mode === 'allow') return { revoked_refresh_tokens: 0 };
    return { revoked_refresh_tokens: this.store.revokeRefreshTokensForClients(this.relayClientIds()) };
  }

  /** True when every redirect URI of the client goes back to a relay origin. */
  isRelayClient(client: { redirect_uris: string[] }): boolean {
    if (client.redirect_uris.length === 0) return false;
    return client.redirect_uris.every((uri) => {
      try {
        return this.config.connectRelay.origins.includes(new URL(uri).origin);
      } catch {
        return false;
      }
    });
  }

  /** True when the relay is turned off and this client is the relay. */
  refuses(client: { redirect_uris: string[] } | null | undefined): boolean {
    return !!client && this.mode === 'deny' && this.isRelayClient(client);
  }

  refusesClientId(clientId: string): boolean {
    if (this.mode !== 'deny') return false;
    return this.refuses(this.store.getClient(clientId));
  }

  private relayClientIds(): string[] {
    return this.store
      .listClientRedirects()
      .filter((c) => this.isRelayClient(c))
      .map((c) => c.client_id);
  }
}

export const RELAY_REFUSED_MESSAGE =
  "This Distral server's admin has turned off Distral Connect, so it can't be reached through mcp.distral.app. Connect to the server's own address instead.";
