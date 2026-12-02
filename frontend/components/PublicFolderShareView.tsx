import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Cloud,
  Folder,
  File as FileIcon,
  Image as ImageIcon,
  Film,
  FileText,
  FileArchive,
  Music,
  Download,
  Archive,
  Search,
  LayoutGrid,
  List as ListIcon,
  Lock,
  ChevronRight,
  ChevronLeft,
  X,
  Moon,
  Sun,
  AlertCircle,
  FolderOpen,
} from 'lucide-react';

export interface PublicFolderFile {
  id: string;
  name: string;
  folderPath: string;
  relativePath: string;
  sizeBytes: number;
  mimeType: string;
  updatedAt: string | null;
  isImage: boolean;
  isVideo: boolean;
  downloadUrl: string | null;
  previewUrl: string | null;
}

export interface PublicFolderPayload {
  shareId: string;
  shareType: 'folder';
  folderName: string;
  allowDownload: boolean;
  expiresAt: string | null;
  maxDownloads: number | null;
  downloadCount: number;
  totalFiles: number;
  totalBytes: number;
  truncated: boolean;
  folders: string[];
  zipUrl: string | null;
  files: PublicFolderFile[];
}

export interface PublicFolderShareViewProps {
  shareId: string;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
}

type MediaFilter = 'all' | 'images' | 'videos' | 'docs';

function formatBytes(bytes: number | null | undefined): string {
  const n = Number(bytes || 0);
  if (!n || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function isDocumentFile(file: PublicFolderFile): boolean {
  const m = (file.mimeType || '').toLowerCase();
  const n = (file.name || '').toLowerCase();
  return (
    m.includes('pdf') ||
    m.includes('word') ||
    m.includes('document') ||
    m.includes('sheet') ||
    m.includes('excel') ||
    m.includes('presentation') ||
    m.startsWith('text/') ||
    /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|md|csv|json)$/.test(n)
  );
}

function renderFileTypeIcon(file: PublicFolderFile, size = 22) {
  const m = (file.mimeType || '').toLowerCase();
  const n = (file.name || '').toLowerCase();
  if (file.isImage || m.startsWith('image/')) {
    return <ImageIcon size={size} className="text-sky-500" />;
  }
  if (file.isVideo || m.startsWith('video/')) {
    return <Film size={size} className="text-violet-500" />;
  }
  if (m.startsWith('audio/')) {
    return <Music size={size} className="text-pink-500" />;
  }
  if (m.includes('zip') || m.includes('archive') || /\.(zip|rar|7z|tar|gz)$/.test(n)) {
    return <FileArchive size={size} className="text-amber-500" />;
  }
  if (isDocumentFile(file)) {
    return <FileText size={size} className="text-emerald-500" />;
  }
  return <FileIcon size={size} className="text-[var(--sub)]" />;
}

export default function PublicFolderShareView({
  shareId,
  isDarkMode,
  onToggleDarkMode,
}: PublicFolderShareViewProps) {
  const [data, setData] = useState<PublicFolderPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [pinRequired, setPinRequired] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);

  const [currentSubPath, setCurrentSubPath] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [brokenImages, setBrokenImages] = useState<Set<string>>(() => new Set());
  const [lightboxFileId, setLightboxFileId] = useState<string | null>(null);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/share/${encodeURIComponent(shareId)}/items`, {
        credentials: 'include',
      });
      const payload = await res.json().catch(() => ({}));
      if (res.status === 403 && /pin/i.test(String(payload?.error || ''))) {
        setPinRequired(true);
        setData(null);
        return;
      }
      if (!res.ok) {
        setPinRequired(false);
        setError({
          status: res.status,
          message: payload?.error || 'This shared folder is unavailable or has expired.',
        });
        return;
      }
      setPinRequired(false);
      setData(payload);
    } catch {
      setError({ status: 0, message: 'Could not reach the server. Please try again.' });
    } finally {
      setLoading(false);
    }
  }, [shareId]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  const handleUnlockPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinInput.trim()) return;
    setUnlocking(true);
    setPinError(null);
    try {
      const res = await fetch(`/s/${encodeURIComponent(shareId)}/unlock`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({ pin: pinInput.trim() }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPinError(payload?.error || 'Incorrect PIN. Please try again.');
        return;
      }
      setPinInput('');
      setPinRequired(false);
      await fetchItems();
    } catch {
      setPinError('Failed to verify PIN. Please try again.');
    } finally {
      setUnlocking(false);
    }
  };

  // Compute immediate child subfolders and files for currentSubPath, or global filtered list when searching/filtering
  const isFiltering = Boolean(searchQuery.trim()) || mediaFilter !== 'all';

  const { visibleSubfolders, visibleFiles } = useMemo(() => {
    if (!data) return { visibleSubfolders: [] as { name: string; fullPath: string; fileCount: number }[], visibleFiles: [] as PublicFolderFile[] };

    const normalizedSearch = searchQuery.trim().toLowerCase();
    const matchesMedia = (f: PublicFolderFile) => {
      if (mediaFilter === 'images') return f.isImage;
      if (mediaFilter === 'videos') return f.isVideo;
      if (mediaFilter === 'docs') return isDocumentFile(f);
      return true;
    };

    if (isFiltering) {
      const filtered = data.files.filter((f) => {
        if (!matchesMedia(f)) return false;
        if (normalizedSearch && !f.name.toLowerCase().includes(normalizedSearch) && !f.relativePath.toLowerCase().includes(normalizedSearch)) {
          return false;
        }
        return true;
      });
      return { visibleSubfolders: [], visibleFiles: filtered };
    }

    // Browse mode: immediate subfolders + files inside currentSubPath
    const prefix = currentSubPath ? `${currentSubPath}/` : '';
    const subMap = new Map<string, number>();

    const registerFolderPath = (rawPath: string) => {
      const clean = rawPath.replace(/^\/+|\/+$/g, '');
      if (!clean) return;
      if (currentSubPath) {
        if (!clean.startsWith(prefix)) return;
        const remainder = clean.slice(prefix.length);
        const nextSeg = remainder.split('/')[0];
        if (nextSeg) {
          const full = `${currentSubPath}/${nextSeg}`;
          if (!subMap.has(full)) subMap.set(full, 0);
        }
      } else {
        const nextSeg = clean.split('/')[0];
        if (nextSeg && !subMap.has(nextSeg)) subMap.set(nextSeg, 0);
      }
    };

    for (const folder of data.folders || []) {
      registerFolderPath(folder);
    }

    const directFiles: PublicFolderFile[] = [];
    for (const file of data.files) {
      const cleanFolder = (file.folderPath || '').replace(/^\/+|\/+$/g, '');
      if (cleanFolder === currentSubPath) {
        directFiles.push(file);
      } else if (currentSubPath ? cleanFolder.startsWith(prefix) : cleanFolder.length > 0) {
        const remainder = currentSubPath ? cleanFolder.slice(prefix.length) : cleanFolder;
        const nextSeg = remainder.split('/')[0];
        if (nextSeg) {
          const full = currentSubPath ? `${currentSubPath}/${nextSeg}` : nextSeg;
          subMap.set(full, (subMap.get(full) || 0) + 1);
        }
      }
    }

    const foldersList = Array.from(subMap.entries())
      .map(([fullPath, fileCount]) => ({
        name: fullPath.split('/').pop() || fullPath,
        fullPath,
        fileCount,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return { visibleSubfolders: foldersList, visibleFiles: directFiles };
  }, [data, currentSubPath, searchQuery, mediaFilter, isFiltering]);

  const previewableImages = useMemo(
    () => visibleFiles.filter((f) => Boolean(f.previewUrl) && !brokenImages.has(f.id)),
    [visibleFiles, brokenImages]
  );

  const lightboxIndex = useMemo(
    () => (lightboxFileId ? previewableImages.findIndex((f) => f.id === lightboxFileId) : -1),
    [lightboxFileId, previewableImages]
  );
  const lightboxFile = lightboxIndex >= 0 ? previewableImages[lightboxIndex] : null;

  useEffect(() => {
    if (!lightboxFile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxFileId(null);
      } else if (e.key === 'ArrowRight' && previewableImages.length > 1) {
        const next = previewableImages[(lightboxIndex + 1) % previewableImages.length];
        if (next) setLightboxFileId(next.id);
      } else if (e.key === 'ArrowLeft' && previewableImages.length > 1) {
        const prev = previewableImages[(lightboxIndex - 1 + previewableImages.length) % previewableImages.length];
        if (prev) setLightboxFileId(prev.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxFile, lightboxIndex, previewableImages]);

  const breadcrumbSegments = currentSubPath ? currentSubPath.split('/').filter(Boolean) : [];

  const markBrokenImage = (id: string) => {
    setBrokenImages((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--tx)] flex flex-col">
      {/* 3-Zone Clean Top Bar */}
      <header className="sticky top-0 z-30 h-16 bg-[var(--sf)]/90 backdrop-blur-md border-b border-[var(--bd)]">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          {/* Left: Brand Wordmark */}
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-8 h-8 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] flex items-center justify-center shrink-0">
              <Cloud size={17} />
            </div>
            <span className="text-sm font-extrabold tracking-tight text-[var(--tx)] whitespace-nowrap">
              Cloudyte
            </span>
          </div>

          {/* Center: Interactive Breadcrumb Trail */}
          {data && (
            <nav
              aria-label="Folder breadcrumb"
              className="hidden md:flex items-center gap-1 min-w-0 flex-1 justify-center overflow-x-auto no-scrollbar"
            >
              <button
                type="button"
                onClick={() => setCurrentSubPath('')}
                className={`px-2 py-1 rounded-lg text-xs font-semibold truncate max-w-[200px] transition-colors whitespace-nowrap ${
                  !currentSubPath
                    ? 'text-[var(--tx)]'
                    : 'text-[var(--sub)] hover:text-[var(--tx)] hover:bg-[var(--bg)]'
                }`}
              >
                {data.folderName}
              </button>
              {breadcrumbSegments.map((seg, idx) => {
                const targetPath = breadcrumbSegments.slice(0, idx + 1).join('/');
                const isLast = idx === breadcrumbSegments.length - 1;
                return (
                  <React.Fragment key={targetPath}>
                    <ChevronRight size={13} className="text-[var(--sub)] shrink-0" />
                    <button
                      type="button"
                      onClick={() => setCurrentSubPath(targetPath)}
                      className={`px-2 py-1 rounded-lg text-xs font-semibold truncate max-w-[160px] transition-colors whitespace-nowrap ${
                        isLast
                          ? 'text-[var(--tx)]'
                          : 'text-[var(--sub)] hover:text-[var(--tx)] hover:bg-[var(--bg)]'
                      }`}
                    >
                      {seg}
                    </button>
                  </React.Fragment>
                );
              })}
            </nav>
          )}

          {/* Right: Theme Toggle + Single Primary CTA */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleDarkMode}
              className="w-9 h-9 rounded-xl border border-[var(--bd)] bg-[var(--bg)] text-[var(--sub)] hover:text-[var(--tx)] flex items-center justify-center transition-colors shrink-0"
              aria-label={isDarkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {isDarkMode ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            {data?.allowDownload && data.zipUrl && data.totalFiles > 0 && (
              <a
                href={data.zipUrl}
                className="h-9 px-4 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold flex items-center gap-1.5 transition-all active:scale-[0.98] whitespace-nowrap shrink-0"
              >
                <Archive size={14} />
                <span>Download All ZIP</span>
              </a>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {loading ? (
          <div className="space-y-6">
            <div className="space-y-2">
              <div className="h-7 w-56 rounded-lg bg-[var(--sf)] border border-[var(--bd)] animate-pulse" />
              <div className="h-4 w-72 rounded-md bg-[var(--sf)] border border-[var(--bd)] animate-pulse" />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
              {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                <div
                  key={i}
                  className="rounded-2xl bg-[var(--sf)] border border-[var(--bd)] overflow-hidden"
                >
                  <div className="aspect-[4/3] bg-[var(--bg)] animate-pulse" />
                  <div className="p-3 space-y-2">
                    <div className="h-3.5 w-3/4 rounded bg-[var(--bg)] animate-pulse" />
                    <div className="h-3 w-1/2 rounded bg-[var(--bg)] animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : pinRequired ? (
          <div className="max-w-sm mx-auto mt-12 sm:mt-20 p-6 sm:p-7 rounded-[28px] bg-[var(--sf)] border border-[var(--bd)] space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[var(--pi)] text-[var(--pit)] flex items-center justify-center shrink-0">
                <Lock size={18} />
              </div>
              <div>
                <h1 className="text-lg font-extrabold tracking-tight text-[var(--tx)]">
                  PIN Protected Folder
                </h1>
                <p className="text-xs text-[var(--sub)] mt-0.5 leading-relaxed">
                  Enter the share PIN to browse and download files in this folder.
                </p>
              </div>
            </div>

            <form onSubmit={handleUnlockPin} className="space-y-3.5">
              <input
                type="password"
                autoFocus
                required
                maxLength={64}
                placeholder="Enter PIN code"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                className="w-full h-11 px-4 rounded-2xl bg-[var(--bg)] border border-[var(--bd)] text-sm font-medium text-[var(--tx)] outline-none focus:border-[var(--primary)] transition-colors"
              />
              {pinError && (
                <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{pinError}</p>
              )}
              <button
                type="submit"
                disabled={unlocking || !pinInput.trim()}
                className="w-full h-11 rounded-2xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold transition-all active:scale-[0.98] disabled:opacity-50"
              >
                {unlocking ? 'Verifying...' : 'Unlock Folder'}
              </button>
            </form>
          </div>
        ) : error ? (
          <div className="max-w-md mx-auto mt-12 sm:mt-20 p-7 rounded-[28px] bg-[var(--sf)] border border-[var(--bd)] text-center space-y-3">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-rose-500/12 text-rose-600 dark:text-rose-400 flex items-center justify-center">
              <AlertCircle size={22} />
            </div>
            <h1 className="text-lg font-extrabold tracking-tight text-[var(--tx)]">
              Unable to open shared folder
            </h1>
            <p className="text-xs text-[var(--sub)] leading-relaxed">{error.message}</p>
            {error.status === 400 && (
              <a
                href={`/api/public/download/${encodeURIComponent(shareId)}`}
                className="inline-flex items-center gap-1.5 mt-2 px-4 h-9 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold"
              >
                <Download size={14} />
                <span>Download File</span>
              </a>
            )}
          </div>
        ) : data ? (
          <div className="space-y-5">
            {/* Folder Heading & Quiet Unboxed Metadata */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--tx)] break-words">
                  {currentSubPath ? breadcrumbSegments[breadcrumbSegments.length - 1] : data.folderName}
                </h1>
              </div>
              <p className="text-xs text-[var(--sub)] tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  {data.totalFiles} {data.totalFiles === 1 ? 'file' : 'files'}
                </span>
                <span aria-hidden="true">·</span>
                <span>{formatBytes(data.totalBytes)}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {data.expiresAt ? `Expires ${formatDate(data.expiresAt)}` : 'No expiry'}
                </span>
                {data.maxDownloads ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {data.downloadCount} / {data.maxDownloads} downloads used
                    </span>
                  </>
                ) : null}
                {!data.allowDownload && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>View only</span>
                  </>
                )}
                {data.truncated && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Showing first 500 files</span>
                  </>
                )}
              </p>

              {/* Mobile Breadcrumb Trail */}
              {currentSubPath && (
                <div className="flex md:hidden items-center gap-1 overflow-x-auto no-scrollbar pt-1">
                  <button
                    type="button"
                    onClick={() => setCurrentSubPath('')}
                    className="text-xs font-semibold text-[var(--primary)] whitespace-nowrap"
                  >
                    {data.folderName}
                  </button>
                  {breadcrumbSegments.map((seg, idx) => {
                    const targetPath = breadcrumbSegments.slice(0, idx + 1).join('/');
                    return (
                      <React.Fragment key={targetPath}>
                        <ChevronRight size={12} className="text-[var(--sub)] shrink-0" />
                        <button
                          type="button"
                          onClick={() => setCurrentSubPath(targetPath)}
                          className="text-xs font-semibold text-[var(--sub)] hover:text-[var(--tx)] whitespace-nowrap"
                        >
                          {seg}
                        </button>
                      </React.Fragment>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Filter & View Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[200px] max-w-sm">
                <Search
                  size={15}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--sub)] pointer-events-none"
                />
                <input
                  type="text"
                  placeholder="Search inside folder..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full h-9 pl-9 pr-8 rounded-xl bg-[var(--sf)] border border-[var(--bd)] text-xs font-medium text-[var(--tx)] outline-none focus:border-[var(--primary)] transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--sub)] hover:text-[var(--tx)]"
                    aria-label="Clear search"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Media Type Segmented Filter */}
                <div className="inline-flex items-center p-0.5 rounded-xl bg-[var(--sf)] border border-[var(--bd)]">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'images', label: 'Images' },
                      { id: 'videos', label: 'Videos' },
                      { id: 'docs', label: 'Docs' },
                    ] as const
                  ).map((tab) => {
                    const active = mediaFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setMediaFilter(tab.id)}
                        className={`h-8 px-3 rounded-[10px] text-xs font-semibold transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-[var(--pi)] text-[var(--pit)]'
                            : 'text-[var(--sub)] hover:text-[var(--tx)]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {/* Grid / List Toggle */}
                <div className="inline-flex items-center p-0.5 rounded-xl bg-[var(--sf)] border border-[var(--bd)]">
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    className={`w-8 h-8 rounded-[10px] flex items-center justify-center transition-colors ${
                      viewMode === 'grid'
                        ? 'bg-[var(--pi)] text-[var(--pit)]'
                        : 'text-[var(--sub)] hover:text-[var(--tx)]'
                    }`}
                    aria-label="Grid view"
                    title="Grid view"
                  >
                    <LayoutGrid size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    className={`w-8 h-8 rounded-[10px] flex items-center justify-center transition-colors ${
                      viewMode === 'list'
                        ? 'bg-[var(--pi)] text-[var(--pit)]'
                        : 'text-[var(--sub)] hover:text-[var(--tx)]'
                    }`}
                    aria-label="List view"
                    title="List view"
                  >
                    <ListIcon size={15} />
                  </button>
                </div>
              </div>
            </div>

            {/* Empty State */}
            {visibleSubfolders.length === 0 && visibleFiles.length === 0 ? (
              <div className="py-20 px-6 text-center rounded-[24px] bg-[var(--sf)] border border-[var(--bd)] space-y-2.5">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-[var(--bg)] border border-[var(--bd)] text-[var(--sub)] flex items-center justify-center">
                  <FolderOpen size={22} />
                </div>
                <p className="text-sm font-semibold text-[var(--tx)]">
                  {isFiltering ? 'No matching files' : 'This folder is empty'}
                </p>
                <p className="text-xs text-[var(--sub)]">
                  {isFiltering
                    ? 'Try clearing your search term or switching media filters.'
                    : 'There are no publicly shared files in this folder.'}
                </p>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                {visibleSubfolders.map((folder) => (
                  <button
                    key={folder.fullPath}
                    type="button"
                    onClick={() => setCurrentSubPath(folder.fullPath)}
                    className="group text-left rounded-2xl bg-[var(--sf)] border border-[var(--bd)] hover:border-[var(--primary)]/50 transition-colors overflow-hidden flex flex-col"
                  >
                    <div className="aspect-[4/3] bg-[var(--bg)] flex items-center justify-center">
                      <Folder
                        size={38}
                        className="text-amber-500/90 group-hover:scale-105 transition-transform"
                        fill="currentColor"
                        fillOpacity={0.18}
                      />
                    </div>
                    <div className="p-3 space-y-0.5 min-w-0">
                      <p className="text-xs font-semibold text-[var(--tx)] truncate">
                        {folder.name}
                      </p>
                      <p className="text-[11px] text-[var(--sub)] tabular-nums">
                        {folder.fileCount} {folder.fileCount === 1 ? 'item' : 'items'}
                      </p>
                    </div>
                  </button>
                ))}

                {visibleFiles.map((file) => {
                  const canPreviewImg = Boolean(file.previewUrl) && !brokenImages.has(file.id);
                  return (
                    <div
                      key={file.id}
                      className="group rounded-2xl bg-[var(--sf)] border border-[var(--bd)] hover:border-[var(--primary)]/40 transition-colors overflow-hidden flex flex-col"
                    >
                      <div
                        onClick={() => {
                          if (canPreviewImg) setLightboxFileId(file.id);
                        }}
                        className={`aspect-[4/3] bg-[var(--bg)] relative flex items-center justify-center overflow-hidden ${
                          canPreviewImg ? 'cursor-zoom-in' : ''
                        }`}
                      >
                        {canPreviewImg && file.previewUrl ? (
                          <img
                            src={file.previewUrl}
                            alt={file.name}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() => markBrokenImage(file.id)}
                            className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                          />
                        ) : (
                          <div className="w-12 h-12 rounded-2xl bg-[var(--sf)] border border-[var(--bd)] flex items-center justify-center">
                            {renderFileTypeIcon(file, 22)}
                          </div>
                        )}
                      </div>

                      <div className="p-3 flex items-center justify-between gap-2 min-w-0">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[var(--tx)] truncate" title={file.name}>
                            {file.name}
                          </p>
                          <p className="text-[11px] text-[var(--sub)] truncate tabular-nums mt-0.5">
                            {formatBytes(file.sizeBytes)}
                            {isFiltering && file.folderPath ? ` · ${file.folderPath}` : ''}
                          </p>
                        </div>
                        {file.downloadUrl && (
                          <a
                            href={file.downloadUrl}
                            className="w-8 h-8 rounded-xl border border-[var(--bd)] bg-[var(--bg)] text-[var(--sub)] hover:text-[var(--primary)] hover:border-[var(--primary)]/40 flex items-center justify-center shrink-0 transition-colors"
                            title={`Download ${file.name}`}
                            aria-label={`Download ${file.name}`}
                          >
                            <Download size={14} />
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              /* Compact High-Density List View */
              <div className="bg-[var(--sf)] border border-[var(--bd)] rounded-2xl overflow-hidden divide-y divide-[var(--bd)]/75">
                {visibleSubfolders.map((folder) => (
                  <button
                    key={folder.fullPath}
                    type="button"
                    onClick={() => setCurrentSubPath(folder.fullPath)}
                    className="w-full px-4 py-3 flex items-center justify-between gap-4 hover:bg-[var(--bg)]/60 transition-colors text-left"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-9 h-9 rounded-xl bg-amber-500/12 text-amber-500 flex items-center justify-center shrink-0">
                        <Folder size={17} fill="currentColor" fillOpacity={0.2} />
                      </span>
                      <span className="text-xs font-semibold text-[var(--tx)] truncate">
                        {folder.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-4 shrink-0 text-xs text-[var(--sub)] tabular-nums">
                      <span>
                        {folder.fileCount} {folder.fileCount === 1 ? 'item' : 'items'}
                      </span>
                      <ChevronRight size={15} />
                    </div>
                  </button>
                ))}

                {visibleFiles.map((file) => {
                  const canPreviewImg = Boolean(file.previewUrl) && !brokenImages.has(file.id);
                  return (
                    <div
                      key={file.id}
                      className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-[var(--bg)]/60 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        {canPreviewImg && file.previewUrl ? (
                          <button
                            type="button"
                            onClick={() => setLightboxFileId(file.id)}
                            className="w-9 h-9 rounded-xl overflow-hidden bg-[var(--bg)] border border-[var(--bd)] shrink-0 cursor-zoom-in"
                          >
                            <img
                              src={file.previewUrl}
                              alt={file.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={() => markBrokenImage(file.id)}
                              className="w-full h-full object-cover"
                            />
                          </button>
                        ) : (
                          <span className="w-9 h-9 rounded-xl bg-[var(--bg)] border border-[var(--bd)] flex items-center justify-center shrink-0">
                            {renderFileTypeIcon(file, 16)}
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[var(--tx)] truncate">
                            {file.name}
                          </p>
                          {isFiltering && file.folderPath && (
                            <p className="text-[11px] text-[var(--sub)] truncate">
                              {file.folderPath}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-4 shrink-0">
                        <span className="text-xs text-[var(--sub)] tabular-nums whitespace-nowrap">
                          {formatBytes(file.sizeBytes)}
                        </span>
                        <span className="hidden sm:inline text-xs text-[var(--sub)] tabular-nums whitespace-nowrap w-24 text-right">
                          {formatDate(file.updatedAt)}
                        </span>
                        {file.downloadUrl && (
                          <a
                            href={file.downloadUrl}
                            className="h-8 px-3 rounded-xl border border-[var(--bd)] bg-[var(--bg)] text-[var(--tx)] hover:border-[var(--primary)]/50 hover:text-[var(--primary)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                          >
                            <Download size={13} />
                            <span className="hidden sm:inline">Download</span>
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </main>

      {/* Lightbox Image Preview Modal */}
      {lightboxFile && lightboxFile.previewUrl && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-sm flex flex-col"
          onClick={() => setLightboxFileId(null)}
        >
          <div
            className="h-14 px-4 sm:px-6 flex items-center justify-between gap-4 border-b border-white/10 text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">{lightboxFile.name}</p>
              <p className="text-[11px] text-white/65 tabular-nums">
                {formatBytes(lightboxFile.sizeBytes)} · {lightboxIndex + 1} of {previewableImages.length}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {lightboxFile.downloadUrl && (
                <a
                  href={lightboxFile.downloadUrl}
                  className="h-9 px-3.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Download size={14} />
                  <span>Download</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => setLightboxFileId(null)}
                className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors"
                aria-label="Close preview"
              >
                <X size={17} />
              </button>
            </div>
          </div>

          <div
            className="flex-1 relative flex items-center justify-center p-4 sm:p-8 min-h-0"
            onClick={(e) => e.stopPropagation()}
          >
            {previewableImages.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  const prev =
                    previewableImages[
                      (lightboxIndex - 1 + previewableImages.length) % previewableImages.length
                    ];
                  if (prev) setLightboxFileId(prev.id);
                }}
                className="absolute left-3 sm:left-6 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors"
                aria-label="Previous image"
              >
                <ChevronLeft size={20} />
              </button>
            )}

            <img
              src={lightboxFile.previewUrl}
              alt={lightboxFile.name}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[80vh] object-contain rounded-xl shadow-2xl"
            />

            {previewableImages.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  const next = previewableImages[(lightboxIndex + 1) % previewableImages.length];
                  if (next) setLightboxFileId(next.id);
                }}
                className="absolute right-3 sm:right-6 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors"
                aria-label="Next image"
              >
                <ChevronRight size={20} />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
