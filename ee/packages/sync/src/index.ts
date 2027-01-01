// Copyright (c) Distral. Commercial license — see ee/LICENSE.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  extractHumanLocks,
  requireFeature,
  type AuthPrincipal,
  type FeatureSet,
} from '@distral/shared';
import type { KnowledgeService, ProposalService } from '@distral/core';

export interface ExternalSyncItem {
  external_id: string;
  source: 'confluence' | 'notion';
  cursor: string;
  page_path: string;
  workspace: string;
  title: string;
  markdown: string;
  updated_at: string;
}

export interface ExternalSyncOutcome {
  external_id: string;
  page_path: string;
  action: 'created' | 'updated' | 'proposed_locked_or_modified' | 'skipped_unchanged';
  proposal_id?: string;
}

/**
 * Incremental cursor-tracked external sync engine for Confluence/Notion.
 * Clean pages update directly; pages with human locks or local edits since the
 * last synced revision automatically stage a reviewable proposal instead.
 * Gated behind `external_sync` (402 FEATURE_NOT_LICENSED under Community).
 */
export class EnterpriseExternalSyncService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly features: FeatureSet,
    private readonly knowledge: KnowledgeService,
    private readonly proposals: ProposalService,
  ) {}

  init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ee_external_sync_cursors (
        source TEXT NOT NULL,
        external_id TEXT NOT NULL,
        page_path TEXT NOT NULL,
        last_cursor TEXT NOT NULL,
        last_revision TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (source, external_id)
      );
      CREATE TABLE IF NOT EXISTS ee_external_sync_outbox (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        external_id TEXT NOT NULL,
        page_path TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL
      );
    `);
  }

  async syncBatch(principal: AuthPrincipal, items: ExternalSyncItem[]): Promise<ExternalSyncOutcome[]> {
    requireFeature(this.features, 'external_sync');
    const outcomes: ExternalSyncOutcome[] = [];

    for (const item of items) {
      const existingCursor = this.db
        .prepare('SELECT * FROM ee_external_sync_cursors WHERE source = ? AND external_id = ?')
        .get(item.source, item.external_id) as
        | { last_cursor: string; last_revision: string; page_path: string }
        | undefined;

      if (existingCursor && existingCursor.last_cursor === item.cursor) {
        outcomes.push({ external_id: item.external_id, page_path: item.page_path, action: 'skipped_unchanged' });
        continue;
      }

      const authBasis = {
        mode: 'user_directed' as const,
        user_intent_summary: `External ${item.source} sync for ${item.external_id}`,
      };
      let current;
      try {
        current = await this.knowledge.readPage(principal, { page_path: item.page_path });
      } catch {
        current = null;
      }

      if (!current) {
        const created = await this.knowledge.createPage(principal, {
          page_path: item.page_path,
          workspace: item.workspace,
          title: item.title,
          content_markdown: item.markdown,
          sources: [{ type: 'other', ref: `${item.source}:${item.external_id}`, title: item.title }],
          actor: `ee-sync:${item.source}`,
          client: 'ee-external-sync',
          authorization_basis: authBasis,
        });
        this.upsertCursor(item.source, item.external_id, item.page_path, item.cursor, created.revision);
        outcomes.push({ external_id: item.external_id, page_path: item.page_path, action: 'created' });
        continue;
      }

      const hasLocks = extractHumanLocks(current.content_markdown).length > 0;
      const locallyModified = Boolean(existingCursor && current.revision !== existingCursor.last_revision);

      if (hasLocks || locallyModified) {
        const proposal = await this.proposals.proposeChange(principal, {
          operation: 'update',
          page_path: item.page_path,
          expected_revision: current.revision,
          content_markdown: item.markdown,
          change_summary: `External ${item.source} update (${item.external_id})${hasLocks ? ' — preserved locks need review' : ' — local edits detected'}`,
          sources: [{ type: 'other', ref: `${item.source}:${item.external_id}`, title: item.title }],
          actor: `ee-sync:${item.source}`,
          client: 'ee-external-sync',
          authorization_basis: authBasis,
        });
        this.upsertCursor(item.source, item.external_id, item.page_path, item.cursor, current.revision);
        outcomes.push({
          external_id: item.external_id,
          page_path: item.page_path,
          action: 'proposed_locked_or_modified',
          proposal_id: proposal.id,
        });
        continue;
      }

      const updated = await this.knowledge.updatePage(principal, {
        page_path: item.page_path,
        expected_revision: current.revision,
        title: item.title,
        content_markdown: item.markdown,
        sources: [{ type: 'other', ref: `${item.source}:${item.external_id}`, title: item.title }],
        actor: `ee-sync:${item.source}`,
        client: 'ee-external-sync',
        authorization_basis: authBasis,
      });
      this.upsertCursor(item.source, item.external_id, item.page_path, item.cursor, updated.revision);
      outcomes.push({ external_id: item.external_id, page_path: item.page_path, action: 'updated' });
    }

    return outcomes;
  }

  enqueueOutbox(source: 'confluence' | 'notion', externalId: string, pagePath: string, payload: Record<string, unknown>): string {
    requireFeature(this.features, 'external_sync');
    const id = `out_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    this.db
      .prepare(
        `INSERT INTO ee_external_sync_outbox (id, source, external_id, page_path, payload_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(id, source, externalId, pagePath, JSON.stringify(payload), new Date().toISOString());
    return id;
  }

  async drainOutbox(sender: (item: { id: string; source: string; external_id: string; page_path: string; payload: Record<string, unknown> }) => Promise<void>): Promise<number> {
    requireFeature(this.features, 'external_sync');
    const rows = this.db
      .prepare("SELECT * FROM ee_external_sync_outbox WHERE status = 'pending' ORDER BY created_at ASC LIMIT 50")
      .all() as Array<{ id: string; source: string; external_id: string; page_path: string; payload_json: string }>;
    let sent = 0;
    for (const row of rows) {
      await sender({
        id: row.id,
        source: row.source,
        external_id: row.external_id,
        page_path: row.page_path,
        payload: JSON.parse(row.payload_json) as Record<string, unknown>,
      });
      this.db.prepare("UPDATE ee_external_sync_outbox SET status = 'sent' WHERE id = ?").run(row.id);
      sent += 1;
    }
    return sent;
  }

  private upsertCursor(source: string, externalId: string, pagePath: string, cursor: string, revision: string): void {
    this.db
      .prepare(
        `INSERT INTO ee_external_sync_cursors (source, external_id, page_path, last_cursor, last_revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(source, external_id) DO UPDATE SET
           page_path = excluded.page_path,
           last_cursor = excluded.last_cursor,
           last_revision = excluded.last_revision,
           updated_at = excluded.updated_at`,
      )
      .run(source, externalId, pagePath, cursor, revision, new Date().toISOString());
  }
}
