import { ExternalLink, GitBranch, History, Link2, ShieldAlert } from 'lucide-react';
import type { PageReadResponse } from '../api';

export function ContextDrawer({
  page,
  onSelectPage,
}: {
  page: PageReadResponse;
  onSelectPage: (path: string) => void;
}) {
  const { frontmatter, backlinks, outgoing_links } = page;

  return (
    <aside className="w-full xl:w-80 shrink-0 border-t xl:border-t-0 xl:border-l border-[#E2E4E9] bg-[#F8F9FA] p-5 space-y-6 text-xs xl:overflow-y-auto">
      {/* Provenance */}
      <section>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] mb-2.5">
          Provenance &amp; Revision
        </h3>
        <dl className="space-y-1.5 text-[#374151]">
          <div className="flex justify-between gap-2">
            <dt className="text-[#6B7280]">Page ID</dt>
            <dd className="font-mono text-[11px] truncate">{frontmatter.id}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-[#6B7280]">Revision</dt>
            <dd className="font-mono text-[11px]">{page.revision.slice(0, 10)}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-[#6B7280]">Updated</dt>
            <dd>{new Date(frontmatter.updated_at).toLocaleString()}</dd>
          </div>
          {frontmatter.last_modified_by && (
            <div className="flex justify-between gap-2">
              <dt className="text-[#6B7280]">Modified By</dt>
              <dd className="truncate">
                {frontmatter.last_modified_by.actor} ({frontmatter.last_modified_by.client})
              </dd>
            </div>
          )}
        </dl>
      </section>

      {/* Source References */}
      <section>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] mb-2">
          Source References ({frontmatter.sources.length})
        </h3>
        {frontmatter.sources.length === 0 ? (
          <p className="text-[#6B7280] italic">No external sources attached.</p>
        ) : (
          <ul className="space-y-1.5">
            {frontmatter.sources.map((src, i) => (
              <li
                key={i}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-white border border-[#E2E4E9] rounded"
              >
                <div className="min-w-0">
                  <span className="text-[10px] uppercase font-semibold text-[#6B7280] mr-1.5">
                    {src.type}
                  </span>
                  <span className="font-mono text-[#141517] truncate">{src.ref}</span>
                </div>
                {src.url && (
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[#1D4ED8] hover:underline shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Relationships & Backlinks */}
      <section>
        <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] mb-2">
          <Link2 className="w-3.5 h-3.5" />
          Backlinks ({backlinks.length})
        </h3>
        {backlinks.length === 0 ? (
          <p className="text-[#6B7280] italic">No incoming links yet.</p>
        ) : (
          <ul className="space-y-1">
            {backlinks.map((bl, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => onSelectPage(bl.source_path)}
                  className="w-full text-left px-2 py-1 rounded hover:bg-[#EAECEF] text-[#1D4ED8] font-mono text-[11px] truncate cursor-pointer"
                >
                  ← {bl.source_path}
                </button>
              </li>
            ))}
          </ul>
        )}

        {outgoing_links.filter((l) => l.link_type !== 'source').length > 0 && (
          <div className="mt-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] mb-1.5">
              <GitBranch className="w-3.5 h-3.5" />
              Related &amp; Outgoing
            </div>
            <ul className="space-y-1">
              {outgoing_links
                .filter((l) => l.link_type !== 'source')
                .map((l, i) => {
                  const targetWiki = l.target_path.startsWith('wiki/')
                    ? l.target_path.endsWith('.md')
                      ? l.target_path
                      : `${l.target_path}.md`
                    : null;
                  return (
                    <li key={i} className="font-mono text-[11px]">
                      {targetWiki ? (
                        <button
                          type="button"
                          onClick={() => onSelectPage(targetWiki)}
                          className="text-[#374151] hover:text-[#1D4ED8] truncate block w-full text-left px-2 py-0.5 cursor-pointer"
                        >
                          → {targetWiki} ({l.link_type})
                        </button>
                      ) : (
                        <span className="text-[#6B7280] px-2 block truncate">
                          → {l.target_path} ({l.link_type})
                        </span>
                      )}
                    </li>
                  );
                })}
            </ul>
          </div>
        )}
      </section>

      {/* Superseded Decisions Ledger */}
      {(frontmatter.superseded_by || frontmatter.superseded_decisions.length > 0) && (
        <section>
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#92400E] mb-2">
            <ShieldAlert className="w-3.5 h-3.5" />
            Superseded Decisions
          </h3>
          {frontmatter.superseded_by && (
            <button
              type="button"
              onClick={() => onSelectPage(frontmatter.superseded_by!)}
              className="w-full text-left mb-2 p-2 bg-[#FEF3C7] border border-[#FDE68A] rounded text-[#92400E] hover:underline cursor-pointer"
            >
              Replaced by <span className="font-mono">{frontmatter.superseded_by}</span>
            </button>
          )}
          <ul className="space-y-2">
            {frontmatter.superseded_decisions.map((sd, i) => (
              <li key={i} className="p-2.5 bg-white border border-[#E2E4E9] rounded space-y-1">
                <div className="text-[10px] text-[#6B7280]">{sd.date}</div>
                <div className="line-through text-[#991B1B]">{sd.replaced}</div>
                <div className="text-[#065F46] font-medium">→ {sd.with}</div>
                {sd.rationale && <div className="text-[#4B5563]">{sd.rationale}</div>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Recent Commits List */}
      {page.recent_revisions && page.recent_revisions.length > 0 && (
        <section>
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] mb-2">
            <History className="w-3.5 h-3.5" />
            Recent Commits
          </h3>
          <ul className="space-y-1.5">
            {page.recent_revisions.slice(0, 6).map((rev) => (
              <li key={rev.commitSha} className="p-2 bg-white border border-[#E2E4E9] rounded">
                <div className="font-medium text-[#141517] line-clamp-2">{rev.subject}</div>
                <div className="mt-1 flex items-center justify-between text-[10px] text-[#6B7280] font-mono">
                  <span>{rev.commitSha.slice(0, 7)}</span>
                  <span>{new Date(rev.committedAt).toLocaleDateString()}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
