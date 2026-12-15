import { useEffect, useState } from 'react';
import { FileText, Search, X } from 'lucide-react';
import { api, type SearchHit } from '../api';

export function SearchModal({
  open,
  onClose,
  onSelectPage,
}: {
  open: boolean;
  onClose: () => void;
  onSelectPage: (path: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [includeRaw, setIncludeRaw] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (!query.trim()) {
      setHits([]);
      return;
    }
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.search(query, { include_raw: includeRaw });
        setHits(res.hits);
      } catch {
        setHits([]);
      } finally {
        setLoading(false);
      }
    }, 140);
    return () => clearTimeout(timer);
  }, [query, includeRaw, open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 flex items-start justify-center pt-[12vh] px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-[#FCFBF9] border border-[#E2E4E9] rounded-lg shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[#E2E4E9]">
          <Search className="w-4 h-4 text-[#6B7280]" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search canonical pages, headings, decisions..."
            className="flex-1 text-sm bg-transparent focus:outline-none text-[#141517]"
          />
          <label className="flex items-center gap-1.5 text-[11px] text-[#4B5563] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeRaw}
              onChange={(e) => setIncludeRaw(e.target.checked)}
              className="rounded border-[#D1D5DB]"
            />
            Include /raw/
          </label>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#6B7280] hover:text-[#141517] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto divide-y divide-[#E2E4E9]">
          {loading && (
            <div className="px-4 py-6 text-xs text-[#6B7280] text-center">Searching...</div>
          )}
          {!loading && query.trim() && hits.length === 0 && (
            <div className="px-4 py-6 text-xs text-[#6B7280] text-center">
              No matching pages found.
            </div>
          )}
          {!loading &&
            hits.map((hit) => (
              <button
                key={`${hit.page_path}:${hit.heading_path}`}
                type="button"
                onClick={() => {
                  if (!hit.is_raw) {
                    onSelectPage(hit.page_path);
                    onClose();
                  }
                }}
                className="w-full text-left px-4 py-3 hover:bg-[#F4F5F7] transition cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />
                    <span className="text-sm font-medium text-[#141517] truncate">
                      {hit.title}
                    </span>
                    <span className="text-[11px] font-mono text-[#6B7280] truncate">
                      {hit.page_path}
                    </span>
                  </div>
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#EAECEF] text-[#374151] shrink-0">
                    {hit.workspace}
                  </span>
                </div>
                <div className="text-[11px] text-[#6B7280] mb-1">{hit.heading_path}</div>
                <div className="text-xs text-[#374151] line-clamp-2">{hit.snippet}</div>
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}
