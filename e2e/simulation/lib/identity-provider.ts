import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

export interface Identity {
  email: string;
  name: string;
}

/**
 * A stand-in for Google or Okta, so the simulation can have several people. It shows a page with
 * everyone's name; choosing one signs them in. Scripts skip the page with `?as=<email>`.
 */
export class IdentityProvider {
  private readonly people = new Map<string, Identity>();
  private readonly codes = new Map<string, { person: Identity; nonce: string; clientId: string }>();

  private constructor(
    readonly url: string,
    private readonly server: http.Server,
  ) {}

  static async start(): Promise<IdentityProvider> {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'sim', alg: 'RS256', use: 'sig' };
    const server = http.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const idp = new IdentityProvider(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, server);

    const json = (res: http.ServerResponse, status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    server.on('request', async (req, res) => {
      const url = new URL(req.url ?? '/', idp.url);
      if (url.pathname === '/.well-known/openid-configuration') {
        return json(res, 200, {
          issuer: idp.url,
          authorization_endpoint: `${idp.url}/authorize`,
          token_endpoint: `${idp.url}/token`,
          jwks_uri: `${idp.url}/jwks`,
        });
      }
      if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });
      if (url.pathname === '/authorize') {
        const person = idp.people.get(url.searchParams.get('as') ?? '');
        if (!person) {
          const links = [...idp.people.values()].map((p) => {
            const choice = new URL(url);
            choice.searchParams.set('as', p.email);
            return `<li><a href="${choice.pathname}${choice.search.replace(/&/g, '&amp;')}">${p.name}</a></li>`;
          });
          res.writeHead(200, { 'content-type': 'text/html' });
          return res.end(`<!doctype html><title>Choose an account</title><ul>${links.join('')}</ul>`);
        }
        const code = randomUUID();
        idp.codes.set(code, {
          person,
          nonce: url.searchParams.get('nonce') ?? '',
          clientId: url.searchParams.get('client_id') ?? '',
        });
        const back = new URL(url.searchParams.get('redirect_uri')!);
        back.searchParams.set('code', code);
        back.searchParams.set('state', url.searchParams.get('state') ?? '');
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (url.pathname === '/token') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const code = new URLSearchParams(body).get('code') ?? '';
        const grant = idp.codes.get(code);
        idp.codes.delete(code);
        if (!grant) return json(res, 400, { error: 'invalid_grant' });
        const idToken = await new SignJWT({
          email: grant.person.email,
          email_verified: true,
          name: grant.person.name,
          nonce: grant.nonce,
        })
          .setProtectedHeader({ alg: 'RS256', kid: 'sim' })
          .setSubject(grant.person.email)
          .setIssuer(idp.url)
          .setAudience(grant.clientId)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey);
        return json(res, 200, { id_token: idToken, access_token: randomUUID(), token_type: 'Bearer' });
      }
      return json(res, 404, { error: 'not_found' });
    });
    return idp;
  }

  add(person: Identity): void {
    this.people.set(person.email, person);
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}
