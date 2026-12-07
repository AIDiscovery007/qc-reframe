import { useEffect, useState } from "react";
import { request } from "../../lib/client";
import type { ProjectPage } from "../../lib/types";

const empty: ProjectPage = { items: [], total: 0, page: 1, pageSize: 24, revision: "" };
const readPage = (page: number, limit: number, q = "", status?: "unstarted") =>
  request<ProjectPage>({ type: "alchemy:projects", page, limit, q, status });

export default function useProjectLibrary(paired: boolean, open: boolean, revision: string, showHidden: boolean, reload = 0) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"unstarted" | undefined>();
  const [data, setData] = useState(empty);
  const [recent, setRecent] = useState(empty);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  // Showing or hiding hidden projects starts again from the first page.
  const [pagedShowHidden, setPagedShowHidden] = useState(showHidden);
  if (pagedShowHidden !== showHidden) { setPagedShowHidden(showHidden); setPage(1); }
  // Every page read while the library is open starts loading and clears the last error.
  const pageQuery = JSON.stringify([paired, open, page, search, status, revision, retry, showHidden, reload]);
  const [loadingQuery, setLoadingQuery] = useState<string>();
  if (loadingQuery !== pageQuery) { setLoadingQuery(pageQuery); if (paired && open) { setLoading(true); setError(""); } }
  useEffect(() => {
    if (!paired) return;
    let cancelled = false;
    void readPage(1, 12).then(
      value => { if (!cancelled) setRecent(value); },
      () => { /* The project library exposes retryable connection errors. */ },
    );
    return () => { cancelled = true; };
  }, [paired, revision, retry, showHidden, reload]);
  useEffect(() => {
    if (!paired || !open) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void readPage(page, 24, search.trim(), status).then(value => {
        if (cancelled) return;
        setData(value);
        setPage(value.page);
      }, (reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)); }).finally(() => { if (!cancelled) setLoading(false); });
    }, search ? 180 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [paired, open, page, search, status, revision, retry, showHidden, reload]);
  return { data, recent, page, search, status, loading, error, setPage,
    setSearch: (value: string) => { setSearch(value); setPage(1); },
    setStatus: (value: "unstarted" | undefined) => { setStatus(value); setPage(1); },
    refresh: () => setRetry(value => value + 1),
  };
}
