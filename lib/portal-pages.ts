const PAGE_SIZE = 500;

interface PortalPage<T> {
  data: T[] | null;
  error: unknown;
  count?: number | null;
}

/**
 * Callers must order by a unique key (e.g. created_at, id) on every request.
 * Only publish the result after all pages have passed the consistency checks.
 */
export async function readPortalPages<T>(
  readPage: (from: number, to: number) => PromiseLike<PortalPage<T>>,
): Promise<T[]> {
  const rows: T[] = [];
  const ids = new Set<string>();
  let total: number | undefined;

  for (;;) {
    const { data, error, count } = await readPage(rows.length, rows.length + PAGE_SIZE - 1);
    if (error) throw error;
    if (!Array.isArray(data) || data.length > PAGE_SIZE) throw new Error('목록 응답을 확인할 수 없습니다.');
    if (count != null) {
      if (!Number.isSafeInteger(count) || count < 0 || (total !== undefined && total !== count)) {
        throw new Error('조회 중 목록 건수가 달라졌습니다.');
      }
      total = count;
    }

    for (const row of data) {
      const id = (row as { id?: unknown } | null)?.id;
      if ((typeof id !== 'string' && typeof id !== 'number') || id === '' || ids.has(String(id))) {
        throw new Error('목록에 식별자가 없거나 중복된 항목이 있습니다.');
      }
      ids.add(String(id));
      rows.push(row);
    }

    // With an exact count, a smaller server limit can shorten *every* page.
    // Without a count, use the first short page as the end of the result.
    if (total === undefined) {
      if (data.length < PAGE_SIZE) return rows;
    } else {
      if (rows.length === total) return rows;
      if (rows.length > total || !data.length) throw new Error('목록 전체를 불러오지 못했습니다.');
    }
  }
}
