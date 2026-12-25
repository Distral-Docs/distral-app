export interface ApiResult<T = any> {
  status: number;
  body: T;
}

/** Someone using the web app: a browser session cookie and the same REST calls the app makes. */
export class Person {
  private cookie = '';

  constructor(
    readonly baseUrl: string,
    readonly email: string,
    readonly name: string,
  ) {}

  get handle(): string {
    return this.email.split('@')[0]!;
  }

  async signIn(): Promise<void> {
    const start = await fetch(`${this.baseUrl}/oauth/web/start?return_to=/`, { redirect: 'manual' });
    const atProvider = new URL(start.headers.get('location')!);
    atProvider.searchParams.set('as', this.email);
    const chosen = await fetch(atProvider, { redirect: 'manual' });
    const back = await fetch(chosen.headers.get('location')!, { redirect: 'manual' });
    const cookie = back.headers.get('set-cookie');
    if (!cookie) throw new Error(`${this.name} could not sign in: ${back.headers.get('location')}`);
    this.cookie = cookie.split(';')[0]!;
  }

  async raw(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { cookie: this.cookie, origin: this.baseUrl, ...headers },
      body,
      redirect: 'manual',
    });
  }

  async call<T = any>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
    const res = await this.raw(
      method,
      path,
      body === undefined ? undefined : JSON.stringify(body),
      body === undefined ? {} : { 'content-type': 'application/json' },
    );
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: keep the text.
    }
    return { status: res.status, body: parsed as T };
  }

  /** A call that has to work for the story to go on. */
  async must<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.call<T>(method, path, body);
    if (res.status >= 400) throw new Error(`${this.name}: ${method} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  }

  page(pagePath: string): Promise<any> {
    return this.must('GET', `/api/page?path=${encodeURIComponent(pagePath)}`);
  }

  async edit(pagePath: string, change: (markdown: string) => string, extra: Record<string, unknown> = {}): Promise<any> {
    const page = await this.page(pagePath);
    return this.must('PUT', '/api/page', {
      page_path: pagePath,
      expected_revision: page.revision,
      content_markdown: change(page.content_markdown),
      ...extra,
    });
  }
}
