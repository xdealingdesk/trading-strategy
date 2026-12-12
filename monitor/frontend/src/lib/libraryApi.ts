import { requestJson } from './http';
import type {
  LibraryArchiveDto,
  LibrarySignalDto,
  LibraryStatusDto,
  LibraryStrategyDetailDto,
  LibraryStrategyDto,
} from '../types/library';

/** Strategy library REST API (contract v1). Same authentication as the other arena routes (lib/http.ts). */
export const libraryApi = {
  getArchive: (signal?: AbortSignal) => requestJson<LibraryArchiveDto>('/api/library/backtests', { signal }),
  getStatus: (signal?: AbortSignal) => requestJson<LibraryStatusDto>('/api/library/status', { signal }),

  /** Sorted by magic. */
  getStrategies: (signal?: AbortSignal) => requestJson<LibraryStrategyDto[]>('/api/library/strategies', { signal }),

  /** 404 when the magic is unknown. */
  getStrategy: (magic: number, signal?: AbortSignal) =>
    requestJson<LibraryStrategyDetailDto>(`/api/library/strategies/${encodeURIComponent(String(magic))}`, { signal }),

  /** Newest first across the library; the server accepts limit 1..200. */
  getSignals: (limit = 50, signal?: AbortSignal) => {
    const safeLimit = Math.min(200, Math.max(1, Math.round(limit)));
    return requestJson<LibrarySignalDto[]>(`/api/library/signals?limit=${safeLimit}`, { signal });
  },
};
