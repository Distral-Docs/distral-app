import type { DatabaseSync } from 'node:sqlite';
import { migrate, type Migration } from './migrations.js';

/**
 * Review bookkeeping for proposed changes, kept beside the proposals table:
 * - who proposed it, as a notification recipient (a proposal's own `created_by` is whatever
 *   name the client sent, so it can't be used to reach the proposer);
 * - who was asked to review it.
 * Recipients use the keys from notification-store (`user:…`, `client:…`).
 */

/** Schema history for proposal_reviews. Append only; see migrations.ts. */
export const REVIEW_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (proposal reviewers)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS proposal_authors (
        proposal_id TEXT PRIMARY KEY,
        recipient TEXT NOT NULL,
        subject TEXT NOT NULL,
        actor_type TEXT NOT NULL,
        client_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS proposal_reviewers (
        proposal_id TEXT NOT NULL,
        recipient TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        PRIMARY KEY (proposal_id, recipient)
      );
      `),
  },
];

export interface ProposalAuthor {
  proposal_id: string;
  recipient: string;
  subject: string;
  actor_type: 'human' | 'agent';
  client_id: string | null;
}

export interface ReviewRequest {
  proposal_id: string;
  recipient: string;
  requested_by: string;
  requested_at: string;
}

export class ReviewStore {
  constructor(private readonly db: DatabaseSync) {}

  init(): void {
    migrate(this.db, 'proposal_reviews', REVIEW_MIGRATIONS);
  }

  recordAuthor(author: ProposalAuthor): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO proposal_authors (proposal_id, recipient, subject, actor_type, client_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(author.proposal_id, author.recipient, author.subject, author.actor_type, author.client_id, new Date().toISOString());
  }

  author(proposalId: string): ProposalAuthor | null {
    const row = this.db.prepare('SELECT * FROM proposal_authors WHERE proposal_id = ?').get(proposalId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      proposal_id: String(row.proposal_id),
      recipient: String(row.recipient),
      subject: String(row.subject),
      actor_type: row.actor_type === 'agent' ? 'agent' : 'human',
      client_id: row.client_id ? String(row.client_id) : null,
    };
  }

  /** Adds reviewers; returns only those newly asked (so they're notified once). */
  request(proposalId: string, recipients: string[], requestedBy: string): string[] {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO proposal_reviewers (proposal_id, recipient, requested_by, requested_at) VALUES (?, ?, ?, ?)`,
    );
    const now = new Date().toISOString();
    const added: string[] = [];
    for (const r of new Set(recipients)) {
      if (Number(insert.run(proposalId, r, requestedBy, now).changes) > 0) added.push(r);
    }
    return added;
  }

  remove(proposalId: string, recipient: string): boolean {
    return (
      Number(
        this.db.prepare('DELETE FROM proposal_reviewers WHERE proposal_id = ? AND recipient = ?').run(proposalId, recipient)
          .changes,
      ) > 0
    );
  }

  reviewers(proposalId: string): ReviewRequest[] {
    return (
      this.db
        .prepare('SELECT * FROM proposal_reviewers WHERE proposal_id = ? ORDER BY requested_at')
        .all(proposalId) as Record<string, unknown>[]
    ).map((r) => ({
      proposal_id: String(r.proposal_id),
      recipient: String(r.recipient),
      requested_by: String(r.requested_by),
      requested_at: String(r.requested_at),
    }));
  }

  /** Proposal ids a recipient was asked to review. */
  requestedOf(recipient: string): string[] {
    return (
      this.db.prepare('SELECT proposal_id FROM proposal_reviewers WHERE recipient = ?').all(recipient) as Array<{
        proposal_id: string;
      }>
    ).map((r) => String(r.proposal_id));
  }
}
