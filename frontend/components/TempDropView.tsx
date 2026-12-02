import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Archive,
  ArrowLeft,
  ArrowUpDown,
  Check,
  ChevronDown,
  Clock,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  File as FileIconLucide,
  FolderUp,
  HardDrive,
  KeyRound,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Terminal,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { saveAs } from 'file-saver';
import FileIcon from './FileIcon';

export interface TempRoomSummary {
  roomCode: string;
  title: string;
  note: string;
  accessMode: 'both' | 'upload_only' | 'download_only';
  storageMode: 'temp_disk' | 'drive';
  targetAccountId: string | null;
  targetAccountName: string | null;
  targetAccountType: string | null;
  targetFolderId: string | null;
  targetFolderName: string | null;
  deleteOnExpire: boolean;
  hasPasscode: boolean;
  isOwner: boolean;
  hasAccountOwner: boolean;
  maxBytes: number;
  usedBytes: number;
  maxFileBytes: number;
  fileCount: number;
  downloadCount: number;
  expiresAt: string;
  createdAt: string;
  sharePath: string;
  shareUrl: string;
}

export interface TempDropFile {
  id: string;
  roomCode: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string | null;
  storageMode?: 'temp_disk' | 'drive';
  uploadedByLabel: string;
  downloadCount: number;
  expiresAt: string | null;
  createdAt: string;
  downloadPath: string;
}

interface DriveFolderOption {
  id: string;
  name: string;
}

interface UploadQueueEntry {
  id: string;
  name: string;
  size: number;
  percent: number;
  status: 'uploading' | 'completed' | 'failed';
  error?: string;
}

interface TempDropViewProps {
  isStandalone?: boolean;
  isAuthenticated: boolean;
  initialRoomCode: string | null;
  accounts?: any[];
  getAuthHeaders: () => Record<string, string>;
  onRoomCodeChange: (roomCode: string | null) => void;
  onShowToast: (message: string, type?: 'success' | 'error') => void;
  onNavigateLogin?: () => void;
  onNavigateFiles?: () => void;
  isDarkMode?: boolean;
  onToggleDarkMode?: () => void;
}

const PREVIEWABLE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'application/pdf',
]);

function isPreviewableTempFile(file: TempDropFile): boolean {
  const mime = String(file.mimeType || '').toLowerCase().split(';')[0].trim();
  return PREVIEWABLE_MIME_TYPES.has(mime);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatRemainingTime(expiresAtIso: string, nowMs: number): string {
  const diffMs = new Date(expiresAtIso).getTime() - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'Expired';
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 60) return `${Math.max(1, totalMinutes)}m left`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 48) return mins > 0 ? `${hours}h ${mins}m left` : `${hours}h left`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h left` : `${days}d left`;
}

function formatRelativeDate(iso: string): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function inferIconType(mimeType: string, name: string): string {
  const m = String(mimeType || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  if (m.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/.test(n)) return 'image';
  if (m.startsWith('video/') || /\.(mp4|mov|webm|mkv)$/.test(n)) return 'video';
  if (m.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac)$/.test(n)) return 'audio';
  if (m.includes('pdf') || n.endsWith('.pdf')) return 'pdf';
  if (m.includes('zip') || /\.(zip|rar|7z|tar|gz)$/.test(n)) return 'zip';
  if (m.startsWith('text/') || /\.(txt|md|json|csv|doc|docx)$/.test(n)) return 'doc';
  return 'other';
}

function accessModeLabel(mode: TempRoomSummary['accessMode']): string {
  if (mode === 'upload_only') return 'Collect only';
  if (mode === 'download_only') return 'Download only';
  return 'Share & collect';
}

function providerShortLabel(accountType?: string | null): string {
  const t = String(accountType || '').toLowerCase();
  if (t === 'tgdrive') return 'TG Drive';
  if (t === 'onedrive') return 'OneDrive';
  return 'Google Drive';
}

function formatDriveOptionLabel(acc: any): string {
  const baseName = acc?.name || acc?.email || providerShortLabel(acc?.accountType);
  return `${baseName} (${providerShortLabel(acc?.accountType)})`;
}

const TTL_OPTIONS = [
  { hours: 1, label: '1h' },
  { hours: 6, label: '6h' },
  { hours: 24, label: '24h' },
  { hours: 72, label: '3d' },
  { hours: 168, label: '7d' },
] as const;

const MODE_PRESETS: Array<{
  id: 'both' | 'upload_only' | 'download_only';
  title: string;
  shortDesc: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'both',
    title: 'Share & Collect',
    shortDesc: 'View, download & upload',
    icon: <ArrowUpDown size={15} />,
  },
  {
    id: 'upload_only',
    title: 'Collect Only',
    shortDesc: 'Private upload inbox',
    icon: <FolderUp size={15} />,
  },
  {
    id: 'download_only',
    title: 'Download Only',
    shortDesc: 'Only you add files',
    icon: <Download size={15} />,
  },
];

export default function TempDropView({
  isStandalone = false,
  isAuthenticated,
  initialRoomCode,
  accounts = [],
  getAuthHeaders,
  onRoomCodeChange,
  onShowToast,
  onNavigateLogin,
  onNavigateFiles,
  isDarkMode,
  onToggleDarkMode,
}: TempDropViewProps) {
  const [fetchedAccounts, setFetchedAccounts] = useState<any[]>([]);
  const availableAccounts = useMemo(
    () => (accounts.length > 0 ? accounts : fetchedAccounts),
    [accounts, fetchedAccounts]
  );

  const [rooms, setRooms] = useState<TempRoomSummary[]>([]);
  const [roomsLoading, setRoomsLoading] = useState(false);
  const [roomsLoadedOnce, setRoomsLoadedOnce] = useState(false);
  const [roomSearch, setRoomSearch] = useState('');
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(initialRoomCode);
  const [activeRoom, setActiveRoom] = useState<TempRoomSummary | null>(null);
  const [roomFiles, setRoomFiles] = useState<TempDropFile[]>([]);
  const [filesHidden, setFilesHidden] = useState(false);
  const [roomLoading, setRoomLoading] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);

  const [passcodeRequired, setPasscodeRequired] = useState<{ roomCode: string; title: string; expiresAt: string } | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [unlockedPasscodes, setUnlockedPasscodes] = useState<Record<string, string>>({});

  // Create Space Modal (strictly authenticated users/admins only)
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [showAdvancedCreate, setShowAdvancedCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newNote, setNewNote] = useState('');
  const [newTtlHours, setNewTtlHours] = useState<number>(24);
  const [newAccessMode, setNewAccessMode] = useState<'both' | 'upload_only' | 'download_only'>('both');
  const [newPasscode, setNewPasscode] = useState('');
  const [storageChoice, setStorageChoice] = useState<'temp_disk' | 'drive'>('temp_disk');
  const [newTargetAccountId, setNewTargetAccountId] = useState<string>('');
  const [newTargetFolderId, setNewTargetFolderId] = useState<string>('root');
  const [createFolders, setCreateFolders] = useState<DriveFolderOption[]>([]);
  const [createFoldersLoading, setCreateFoldersLoading] = useState(false);
  const [keepFilesOnExpire, setKeepFilesOnExpire] = useState(true);
  const [creatingRoom, setCreatingRoom] = useState(false);

  // Join by Code Modal (keeps header uncluttered)
  const [isJoinModalOpen, setIsJoinModalOpen] = useState(false);
  const [joinCodeInput, setJoinCodeInput] = useState('');

  // Room Settings Modal (clean management without inline clutter)
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [editPasscodeInput, setEditPasscodeInput] = useState('');
  const [updatingRoom, setUpdatingRoom] = useState(false);
  const [showCliSnippet, setShowCliSnippet] = useState(false);
  const [confirmDeleteRoom, setConfirmDeleteRoom] = useState(false);

  // Upload & preview state
  const [senderLabel, setSenderLabel] = useState('');
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<UploadQueueEntry[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<TempDropFile | null>(null);

  // Save-to-drive modal
  const [saveTargetFile, setSaveTargetFile] = useState<TempDropFile | null>(null);
  const [saveTargetAccountId, setSaveTargetAccountId] = useState<string>('');
  const [saveTargetFolderId, setSaveTargetFolderId] = useState<string>('root');
  const [saveFolders, setSaveFolders] = useState<DriveFolderOption[]>([]);
  const [saveFoldersLoading, setSaveFoldersLoading] = useState(false);
  const [savingToDrive, setSavingToDrive] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setActiveRoomCode(initialRoomCode);
  }, [initialRoomCode]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!isAuthenticated || accounts.length > 0) return;
    let cancelled = false;
    fetch('/api/accounts', { headers: getAuthHeaders() })
      .then((res) => (res.ok ? res.json() : []))
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setFetchedAccounts(list);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [accounts.length, getAuthHeaders, isAuthenticated]);

  useEffect(() => {
    if (!saveTargetAccountId && availableAccounts.length > 0) {
      setSaveTargetAccountId(availableAccounts[0].id);
    }
  }, [availableAccounts, saveTargetAccountId]);

  useEffect(() => {
    if (storageChoice === 'drive' && !newTargetAccountId && availableAccounts.length > 0) {
      setNewTargetAccountId(availableAccounts[0].id);
    }
  }, [storageChoice, newTargetAccountId, availableAccounts]);

  const loadDriveFolders = useCallback(
    async (
      accountId: string,
      setFolders: React.Dispatch<React.SetStateAction<DriveFolderOption[]>>,
      setLoadingFlag: React.Dispatch<React.SetStateAction<boolean>>
    ) => {
      if (!isAuthenticated || !accountId) {
        setFolders([]);
        return;
      }
      setLoadingFlag(true);
      try {
        const res = await fetch(`/api/files?accountId=${encodeURIComponent(accountId)}`, {
          headers: getAuthHeaders(),
        });
        if (!res.ok) {
          setFolders([]);
          return;
        }
        const items = await res.json();
        const folders: DriveFolderOption[] = (Array.isArray(items) ? items : [])
          .filter((it: any) => it?.type === 'folder' && it?.id)
          .map((it: any) => {
            const rawId = String(it.id);
            const normalizedId = rawId.startsWith('folder:') ? rawId.slice('folder:'.length) : rawId;
            return {
              id: normalizedId || rawId,
              name: String(it.name || normalizedId || 'Folder'),
            };
          });
        setFolders(folders);
      } catch {
        setFolders([]);
      } finally {
        setLoadingFlag(false);
      }
    },
    [getAuthHeaders, isAuthenticated]
  );

  useEffect(() => {
    setNewTargetFolderId('root');
    if (storageChoice === 'drive' && newTargetAccountId) {
      loadDriveFolders(newTargetAccountId, setCreateFolders, setCreateFoldersLoading);
    } else {
      setCreateFolders([]);
    }
  }, [loadDriveFolders, newTargetAccountId, storageChoice]);

  useEffect(() => {
    if (!saveTargetFile || !saveTargetAccountId) return;
    setSaveTargetFolderId('root');
    loadDriveFolders(saveTargetAccountId, setSaveFolders, setSaveFoldersLoading);
  }, [loadDriveFolders, saveTargetAccountId, saveTargetFile]);

  const buildTempHeaders = useCallback(
    (roomCode?: string | null, explicitPasscode?: string): Record<string, string> => {
      const headers: Record<string, string> = isAuthenticated ? { ...getAuthHeaders() } : {};
      if (roomCode) {
        const pass = explicitPasscode ?? unlockedPasscodes[roomCode];
        if (pass) headers['X-Temp-Passcode'] = pass;
      }
      return headers;
    },
    [getAuthHeaders, isAuthenticated, unlockedPasscodes]
  );

  const openRoom = useCallback(
    (code: string | null) => {
      const cleaned = code ? code.trim() : null;
      setActiveRoomCode(cleaned);
      onRoomCodeChange(cleaned);
    },
    [onRoomCodeChange]
  );

  const fetchMyRooms = useCallback(async () => {
    if (!isAuthenticated) return [];
    setRoomsLoading(true);
    try {
      const res = await fetch('/api/temp-rooms', { headers: getAuthHeaders() });
      if (!res.ok) return [];
      const data = await res.json();
      const list = Array.isArray(data?.rooms) ? (data.rooms as TempRoomSummary[]) : [];
      setRooms(list);
      return list;
    } catch {
      return [];
    } finally {
      setRoomsLoading(false);
      setRoomsLoadedOnce(true);
    }
  }, [getAuthHeaders, isAuthenticated]);

  useEffect(() => {
    fetchMyRooms();
  }, [fetchMyRooms]);

  // Auto-select latest active space for signed-in users so they don't hit a blank void
  useEffect(() => {
    if (isAuthenticated && !isStandalone && roomsLoadedOnce && !activeRoomCode && rooms.length > 0) {
      openRoom(rooms[0].roomCode);
    }
  }, [activeRoomCode, isAuthenticated, isStandalone, openRoom, rooms, roomsLoadedOnce]);

  const fetchRoomDetail = useCallback(
    async (roomCode: string, explicitPasscode?: string) => {
      setRoomLoading(true);
      setRoomError(null);
      setPasscodeRequired(null);
      setConfirmDeleteRoom(false);
      try {
        const res = await fetch(`/api/temp-rooms/${encodeURIComponent(roomCode)}`, {
          headers: buildTempHeaders(roomCode, explicitPasscode),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 403 && data?.code === 'TEMP_PASSCODE_REQUIRED') {
          setActiveRoom(null);
          setRoomFiles([]);
          setPasscodeRequired(data.roomSummary || { roomCode, title: 'Protected Temp Space', expiresAt: '' });
          if (explicitPasscode) {
            onShowToast('Incorrect passcode', 'error');
          }
          return;
        }
        if (!res.ok) {
          setActiveRoom(null);
          setRoomFiles([]);
          setRoomError(data?.error || 'This temp space does not exist or has expired.');
          return;
        }
        if (explicitPasscode) {
          setUnlockedPasscodes((prev) => ({ ...prev, [roomCode]: explicitPasscode }));
        }
        setActiveRoom(data.room);
        setFilesHidden(Boolean(data.filesHidden));
        setRoomFiles(Array.isArray(data.files) ? data.files : []);
      } catch {
        setRoomError('Could not reach server');
      } finally {
        setRoomLoading(false);
      }
    },
    [buildTempHeaders, onShowToast]
  );

  useEffect(() => {
    if (activeRoomCode) {
      setIsSettingsModalOpen(false);
      setShowCliSnippet(false);
      setConfirmDeleteRoom(false);
      fetchRoomDetail(activeRoomCode);
    } else {
      setActiveRoom(null);
      setRoomFiles([]);
      setRoomError(null);
      setPasscodeRequired(null);
    }
  }, [activeRoomCode, fetchRoomDetail]);

  const openCreateModal = () => {
    setNewTitle('');
    setNewNote('');
    setNewPasscode('');
    setNewTtlHours(24);
    setNewAccessMode('both');
    setStorageChoice('temp_disk');
    setShowAdvancedCreate(false);
    setIsCreateModalOpen(true);
  };

  const handleJoinByInput = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = joinCodeInput.trim();
    if (!raw) return;
    const match = raw.match(/\/drop\/([A-Za-z0-9_-]{6,32})/);
    const code = match ? match[1] : raw.replace(/[^A-Za-z0-9_-]/g, '');
    if (code.length < 6) {
      onShowToast('Enter a valid share code or /drop link', 'error');
      return;
    }
    setJoinCodeInput('');
    setIsJoinModalOpen(false);
    openRoom(code);
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      onShowToast('Please sign in to create a temp space', 'error');
      return;
    }
    if (creatingRoom) return;
    setCreatingRoom(true);
    try {
      const useDrive = storageChoice === 'drive' && Boolean(newTargetAccountId);
      const chosenFolder = createFolders.find((f) => f.id === newTargetFolderId);
      const res = await fetch('/api/temp-rooms', {
        method: 'POST',
        headers: {
          ...getAuthHeaders(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: newTitle.trim() || 'Temp Space',
          note: newNote.trim(),
          ttlHours: newTtlHours,
          accessMode: newAccessMode,
          passcode: newPasscode.trim() || undefined,
          ...(useDrive
            ? {
                targetAccountId: newTargetAccountId,
                targetFolderId: newTargetFolderId || 'root',
                targetFolderName: newTargetFolderId !== 'root' ? (chosenFolder?.name || newTargetFolderId) : '',
                deleteOnExpire: !keepFilesOnExpire,
              }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Could not create temp space');

      const createdCode = String(data.room?.roomCode || '');
      const createdLink = createdCode ? `${window.location.origin}/drop/${createdCode}` : '';

      setIsCreateModalOpen(false);

      if (createdLink) {
        try {
          await navigator.clipboard.writeText(createdLink);
          setCopiedId(`room_${createdCode}`);
          setTimeout(() => setCopiedId((prev) => (prev === `room_${createdCode}` ? null : prev)), 2500);
          onShowToast('Temp space created & link copied');
        } catch {
          onShowToast('Temp space created');
        }
      } else {
        onShowToast('Temp space created');
      }

      await fetchMyRooms();
      openRoom(createdCode);
    } catch (err: any) {
      onShowToast(err?.message || 'Failed to create temp space', 'error');
    } finally {
      setCreatingRoom(false);
    }
  };

  const handleCopyText = async (value: string, id: string, label = 'Copied link') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      onShowToast(label);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      onShowToast('Could not copy to clipboard', 'error');
    }
  };

  const uploadSingleFile = useCallback(
    (file: File, roomCode: string): Promise<void> => {
      return new Promise((resolve) => {
        const entryId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        setUploadQueue((prev) => [
          { id: entryId, name: file.name, size: file.size, percent: 0, status: 'uploading' },
          ...prev.slice(0, 14),
        ]);

        const xhr = new XMLHttpRequest();
        xhr.open('POST', `/api/temp-rooms/${encodeURIComponent(roomCode)}/upload`, true);
        xhr.withCredentials = true;
        const headers = buildTempHeaders(roomCode);
        for (const key of Object.keys(headers)) {
          const val = headers[key];
          if (typeof val === 'string' && val) xhr.setRequestHeader(key, val);
        }

        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
            setUploadQueue((prev) => prev.map((q) => (q.id === entryId ? { ...q, percent: pct } : q)));
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            setUploadQueue((prev) =>
              prev.map((q) => (q.id === entryId ? { ...q, percent: 100, status: 'completed' } : q))
            );
            resolve();
          } else {
            let errMsg = `Upload failed (${xhr.status})`;
            try {
              const parsed = JSON.parse(xhr.responseText);
              if (parsed?.error) errMsg = parsed.error;
            } catch { /* ignore */ }
            setUploadQueue((prev) =>
              prev.map((q) => (q.id === entryId ? { ...q, status: 'failed', error: errMsg } : q))
            );
            onShowToast(errMsg, 'error');
            resolve();
          }
        };

        xhr.onerror = () => {
          setUploadQueue((prev) =>
            prev.map((q) => (q.id === entryId ? { ...q, status: 'failed', error: 'Network error' } : q))
          );
          onShowToast(`Upload failed for ${file.name}`, 'error');
          resolve();
        };

        const formData = new FormData();
        formData.append('file', file);
        if (!isAuthenticated && senderLabel.trim()) {
          formData.append('uploadedByLabel', senderLabel.trim());
        }
        xhr.send(formData);
      });
    },
    [buildTempHeaders, isAuthenticated, onShowToast, senderLabel]
  );

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      if (!activeRoom) return;
      const items = Array.from(fileList);
      if (items.length === 0) return;
      for (const f of items) {
        await uploadSingleFile(f, activeRoom.roomCode);
      }
      await fetchRoomDetail(activeRoom.roomCode);
      if (isAuthenticated) fetchMyRooms();
    },
    [activeRoom, fetchMyRooms, fetchRoomDetail, isAuthenticated, uploadSingleFile]
  );

  const handleUpdateRoom = async (updates: Record<string, any>, message: string) => {
    if (!activeRoom || updatingRoom) return;
    setUpdatingRoom(true);
    try {
      const res = await fetch(`/api/temp-rooms/${encodeURIComponent(activeRoom.roomCode)}`, {
        method: 'PATCH',
        headers: { ...buildTempHeaders(activeRoom.roomCode), 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Update failed');
      setActiveRoom(data.room);
      if (isAuthenticated) fetchMyRooms();
      onShowToast(message);
    } catch (err: any) {
      onShowToast(err?.message || 'Could not update temp space', 'error');
    } finally {
      setUpdatingRoom(false);
    }
  };

  const handleDeleteRoom = async () => {
    if (!activeRoom) return;
    const code = activeRoom.roomCode;
    try {
      const res = await fetch(`/api/temp-rooms/${encodeURIComponent(code)}`, {
        method: 'DELETE',
        headers: buildTempHeaders(code),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Delete failed');
      setIsSettingsModalOpen(false);
      onShowToast('Temp space deleted');
      const nextList = isAuthenticated ? await fetchMyRooms() : [];
      const fallback = nextList.find((r) => r.roomCode !== code)?.roomCode || null;
      openRoom(fallback);
    } catch (err: any) {
      onShowToast(err?.message || 'Could not delete temp space', 'error');
    }
  };

  const handleDeleteTempFile = async (file: TempDropFile) => {
    if (!activeRoom) return;
    try {
      const res = await fetch(
        `/api/temp-rooms/${encodeURIComponent(activeRoom.roomCode)}/files/${encodeURIComponent(file.id)}`,
        { method: 'DELETE', headers: buildTempHeaders(activeRoom.roomCode) }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Could not delete file');
      onShowToast(`Removed "${file.name}"`);
      if (previewFile?.id === file.id) setPreviewFile(null);
      await fetchRoomDetail(activeRoom.roomCode);
      if (isAuthenticated) fetchMyRooms();
    } catch (err: any) {
      onShowToast(err?.message || 'Could not delete file', 'error');
    }
  };

  const handleDownloadTempFile = async (file: TempDropFile) => {
    if (!activeRoom) return;
    const needsCustomHeaders =
      Boolean(unlockedPasscodes[activeRoom.roomCode]) ||
      (activeRoom.accessMode === 'upload_only' && activeRoom.isOwner);

    if (!needsCustomHeaders) {
      const a = document.createElement('a');
      a.href = file.downloadPath;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => fetchRoomDetail(activeRoom.roomCode), 800);
      return;
    }

    try {
      const res = await fetch(file.downloadPath, { headers: buildTempHeaders(activeRoom.roomCode) });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || 'Download failed');
      }
      const blob = await res.blob();
      saveAs(blob, file.name);
      fetchRoomDetail(activeRoom.roomCode);
    } catch (err: any) {
      onShowToast(err?.message || 'Download failed', 'error');
    }
  };

  const handleDownloadAllZip = async () => {
    if (!activeRoom) return;
    const zipUrl = `/api/temp-rooms/${encodeURIComponent(activeRoom.roomCode)}/zip`;
    const needsCustomHeaders =
      Boolean(unlockedPasscodes[activeRoom.roomCode]) ||
      (activeRoom.accessMode === 'upload_only' && activeRoom.isOwner);

    if (!needsCustomHeaders) {
      const a = document.createElement('a');
      a.href = zipUrl;
      a.download = `${activeRoom.title || activeRoom.roomCode}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }

    try {
      const res = await fetch(zipUrl, { headers: buildTempHeaders(activeRoom.roomCode) });
      if (!res.ok) throw new Error('Archive download failed');
      const blob = await res.blob();
      saveAs(blob, `${activeRoom.title || activeRoom.roomCode}.zip`);
    } catch (err: any) {
      onShowToast(err?.message || 'Could not download ZIP archive', 'error');
    }
  };

  const handleSaveToDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!saveTargetFile || !activeRoom || !saveTargetAccountId || savingToDrive) return;
    setSavingToDrive(true);
    try {
      const res = await fetch(
        `/api/temp-rooms/${encodeURIComponent(activeRoom.roomCode)}/files/${encodeURIComponent(saveTargetFile.id)}/save-to-drive`,
        {
          method: 'POST',
          headers: { ...buildTempHeaders(activeRoom.roomCode), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetAccountId: saveTargetAccountId,
            targetFolderId: saveTargetFolderId || 'root',
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Could not save to cloud drive');
      onShowToast(`Saved "${saveTargetFile.name}" to your drive`);
      setSaveTargetFile(null);
    } catch (err: any) {
      onShowToast(err?.message || 'Save to drive failed', 'error');
    } finally {
      setSavingToDrive(false);
    }
  };

  const filteredRooms = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    if (!q) return rooms;
    return rooms.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.roomCode.toLowerCase().includes(q) ||
        (r.targetAccountName || '').toLowerCase().includes(q)
    );
  }, [rooms, roomSearch]);

  const publicShareUrl = useMemo(() => {
    if (!activeRoom) return '';
    return `${window.location.origin}/drop/${activeRoom.roomCode}`;
  }, [activeRoom]);

  const canUpload = activeRoom ? activeRoom.accessMode !== 'download_only' || activeRoom.isOwner : false;
  const capacityPct = activeRoom && activeRoom.maxBytes > 0
    ? Math.min(100, Math.round((activeRoom.usedBytes / activeRoom.maxBytes) * 100))
    : 0;

  const hasSidebar = isAuthenticated && !isStandalone && rooms.length > 0;

  return (
    <div className={isStandalone ? `min-h-screen bg-[var(--bg)] text-[var(--tx)] flex flex-col ${isDarkMode ? 'dark' : ''}` : 'flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6'}>
      {/* Standalone Guest Top Bar */}
      {isStandalone && (
        <header className="h-14 shrink-0 border-b border-[var(--bd)] bg-[var(--sf)]/90 backdrop-blur-md px-4 md:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-2.5 shrink-0">
            <span className="w-8 h-8 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] flex items-center justify-center">
              <Cloud size={17} fill="currentColor" />
            </span>
            <span className="text-sm font-extrabold tracking-tight text-[var(--tx)] whitespace-nowrap">
              Cloudyte
            </span>
          </div>

          <div className="hidden sm:flex items-center gap-2 text-xs font-medium text-[var(--sub)] truncate">
            {activeRoom ? (
              <>
                <span className="truncate max-w-[260px] text-[var(--tx)] font-semibold">{activeRoom.title}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{formatRemainingTime(activeRoom.expiresAt, nowMs)}</span>
              </>
            ) : (
              <span>Shared Temp Space</span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onToggleDarkMode && (
              <button
                type="button"
                onClick={onToggleDarkMode}
                className="h-8 px-3 text-xs font-medium rounded-xl border border-[var(--bd)] bg-[var(--bg)] text-[var(--sub)] hover:text-[var(--tx)] transition-colors whitespace-nowrap shrink-0"
              >
                {isDarkMode ? 'Light' : 'Dark'}
              </button>
            )}
            {onNavigateLogin && (
              <button
                type="button"
                onClick={onNavigateLogin}
                className="h-8 px-3.5 text-xs font-semibold rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] transition-colors whitespace-nowrap shrink-0"
              >
                Sign in
              </button>
            )}
          </div>
        </header>
      )}

      <div className={isStandalone ? 'w-full max-w-[860px] mx-auto px-4 md:px-6 py-8 flex-1' : 'max-w-[1160px] mx-auto pb-16'}>
        {/* Clean Authenticated Top Header */}
        {isAuthenticated && (
          <div className="flex items-center justify-between gap-4 pb-5">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                {onNavigateFiles && (
                  <button
                    type="button"
                    onClick={onNavigateFiles}
                    className="sm:hidden p-1.5 rounded-lg border border-[var(--bd)] bg-[var(--sf)] text-[var(--sub)] hover:text-[var(--tx)]"
                    title="Back to Files"
                  >
                    <ArrowLeft size={15} />
                  </button>
                )}
                <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-[var(--tx)]">
                  Temp Spaces
                </h1>
              </div>
              <p className="text-xs sm:text-sm text-[var(--sub)] mt-0.5">
                Expiring links to share files or collect uploads
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsJoinModalOpen(true)}
                className="h-9 px-3 rounded-xl border border-[var(--bd)] bg-[var(--sf)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--tx)] transition-colors whitespace-nowrap shrink-0 hidden sm:inline-flex items-center gap-1.5"
              >
                <Link2 size={14} />
                <span>Open Code</span>
              </button>

              <button
                type="button"
                onClick={openCreateModal}
                className="h-9 px-4 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5 transition-all active:scale-[0.98] whitespace-nowrap shrink-0"
              >
                <Plus size={15} />
                <span>New Space</span>
              </button>
            </div>
          </div>
        )}

        {/* Unauthenticated landing on /drop WITHOUT a room code */}
        {!isAuthenticated && !activeRoomCode && !roomLoading && !passcodeRequired && (
          <div className="max-w-md mx-auto mt-10 bg-[var(--sf)] border border-[var(--bd)] rounded-[28px] p-7 text-center space-y-5">
            <div className="w-12 h-12 rounded-2xl bg-[var(--pi)] text-[var(--pit)] flex items-center justify-center mx-auto">
              <Lock size={22} />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-lg font-extrabold tracking-tight text-[var(--tx)]">
                Members Only to Create
              </h1>
              <p className="text-xs text-[var(--sub)] leading-relaxed">
                Sign in to create your own Temp Space, or enter a shared code below to open someone&apos;s space.
              </p>
            </div>

            <form onSubmit={handleJoinByInput} className="flex items-center gap-2">
              <input
                type="text"
                value={joinCodeInput}
                onChange={(e) => setJoinCodeInput(e.target.value)}
                placeholder="Paste /drop/code or space code"
                className="flex-1 h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--bd)] focus:border-[var(--primary)] outline-none text-xs font-medium text-[var(--tx)]"
              />
              <button
                type="submit"
                className="h-10 px-4 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--tx)] whitespace-nowrap shrink-0"
              >
                Open
              </button>
            </form>

            {onNavigateLogin && (
              <div className="pt-2 border-t border-[var(--bd)]">
                <button
                  type="button"
                  onClick={onNavigateLogin}
                  className="w-full h-10 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold transition-colors"
                >
                  Sign in to Cloudyte
                </button>
              </div>
            )}
          </div>
        )}

        {/* Authenticated Empty State (0 spaces & no room code open) */}
        {isAuthenticated && !isStandalone && roomsLoadedOnce && rooms.length === 0 && !activeRoomCode && !roomLoading && !passcodeRequired && !roomError && (
          <div className="max-w-lg mx-auto mt-6 bg-[var(--sf)] border border-[var(--bd)] rounded-[28px] p-8 sm:p-10 text-center space-y-5">
            <div className="w-14 h-14 rounded-2xl bg-[var(--pi)] text-[var(--pit)] flex items-center justify-center mx-auto">
              <UploadCloud size={26} />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-extrabold text-[var(--tx)]">
                No Temp Spaces yet
              </h2>
              <p className="text-xs sm:text-sm text-[var(--sub)] leading-relaxed max-w-sm mx-auto">
                Create a temporary link to share files quickly or collect uploads from anyone—even without an account.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={openCreateModal}
                className="h-10 px-5 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5 transition-all active:scale-[0.98] whitespace-nowrap"
              >
                <Plus size={15} />
                <span>Create Temp Space</span>
              </button>
              <button
                type="button"
                onClick={() => setIsJoinModalOpen(true)}
                className="h-10 px-4 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--tx)] whitespace-nowrap"
              >
                Open share code
              </button>
            </div>
          </div>
        )}

        {/* Initial loading state when authenticated and rooms haven't loaded yet */}
        {isAuthenticated && !roomsLoadedOnce && roomsLoading && !activeRoomCode && (
          <div className="bg-[var(--sf)] border border-[var(--bd)] rounded-[24px] p-10 flex items-center justify-center gap-3 text-sm text-[var(--sub)]">
            <RefreshCw size={18} className="animate-spin" />
            <span>Loading spaces...</span>
          </div>
        )}

        {/* Main Workspace */}
        {(hasSidebar || activeRoomCode || roomLoading || passcodeRequired || roomError) && (
          <div className={`grid gap-5 ${hasSidebar ? 'grid-cols-1 lg:grid-cols-[260px_1fr]' : 'grid-cols-1'}`}>
            {/* Mobile Compact Space Switcher (avoids pushing main workspace below tall sidebar) */}
            {hasSidebar && (
              <div className="lg:hidden flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
                {rooms.map((r) => {
                  const selected = activeRoomCode === r.roomCode;
                  return (
                    <button
                      key={r.roomCode}
                      type="button"
                      onClick={() => openRoom(r.roomCode)}
                      className={`px-3.5 py-2 rounded-xl border text-left shrink-0 transition-colors ${
                        selected
                          ? 'bg-[var(--sel)] border-[var(--primary)]/45 text-[var(--tx)]'
                          : 'bg-[var(--sf)] border-[var(--bd)] text-[var(--sub)]'
                      }`}
                    >
                      <div className="text-xs font-bold truncate max-w-[140px] flex items-center gap-1.5">
                        <span className="truncate">{r.title}</span>
                        {r.hasPasscode && <Lock size={11} className="shrink-0" />}
                      </div>
                      <div className="text-[11px] opacity-80 tabular-nums mt-0.5">
                        {r.fileCount} {r.fileCount === 1 ? 'file' : 'files'} · {formatRemainingTime(r.expiresAt, nowMs)}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Desktop Clean Space List */}
            {hasSidebar && (
              <aside className="hidden lg:flex flex-col bg-[var(--sf)] border border-[var(--bd)] rounded-[24px] p-3.5 h-fit max-h-[calc(100dvh-13rem)] min-h-0">
                <div className="flex items-center justify-between gap-2 px-1.5 pb-2.5 shrink-0">
                  <span className="text-xs font-bold text-[var(--sub)]">
                    My Spaces ({rooms.length})
                  </span>
                  <button
                    type="button"
                    onClick={fetchMyRooms}
                    className="p-1.5 rounded-lg text-[var(--sub)] hover:text-[var(--tx)] hover:bg-[var(--hover)] transition-colors"
                    title="Refresh spaces"
                  >
                    <RefreshCw size={13} className={roomsLoading ? 'animate-spin' : ''} />
                  </button>
                </div>

                {rooms.length > 5 && (
                  <div className="relative mb-2 shrink-0">
                    <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--sub)] pointer-events-none" />
                    <input
                      type="text"
                      value={roomSearch}
                      onChange={(e) => setRoomSearch(e.target.value)}
                      placeholder="Find space..."
                      className="w-full h-8 pl-8 pr-3 rounded-xl bg-[var(--bg)] border border-[var(--bd)] focus:border-[var(--primary)] outline-none text-xs text-[var(--tx)]"
                    />
                  </div>
                )}

                <div className="space-y-1 overflow-y-auto min-h-0 overscroll-contain pr-0.5">
                  {filteredRooms.map((r) => {
                    const isSelected = activeRoomCode === r.roomCode;
                    return (
                      <button
                        key={r.roomCode}
                        type="button"
                        onClick={() => openRoom(r.roomCode)}
                        className={`w-full text-left px-3 py-2.5 rounded-xl transition-colors ${
                          isSelected
                            ? 'bg-[var(--sel)] text-[var(--tx)]'
                            : 'hover:bg-[var(--hover)]/75 text-[var(--tx)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold truncate">{r.title}</span>
                          {r.hasPasscode && <Lock size={11} className="text-[var(--sub)] shrink-0" />}
                        </div>
                        <div className="text-[11px] text-[var(--sub)] mt-0.5 tabular-nums flex items-center justify-between gap-2">
                          <span className="truncate">
                            {r.fileCount} {r.fileCount === 1 ? 'file' : 'files'}
                          </span>
                          <span className="shrink-0">{formatRemainingTime(r.expiresAt, nowMs)}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </aside>
            )}

            {/* Active Space Main Area */}
            <section className="min-w-0 space-y-4">
              {roomLoading && !activeRoom && (
                <div className="bg-[var(--sf)] border border-[var(--bd)] rounded-[24px] p-10 flex items-center justify-center gap-3 text-sm text-[var(--sub)]">
                  <RefreshCw size={18} className="animate-spin" />
                  <span>Loading temp space...</span>
                </div>
              )}

              {passcodeRequired && (
                <div className="bg-[var(--sf)] border border-[var(--bd)] rounded-[28px] p-8 max-w-md mx-auto text-center space-y-4">
                  <div className="w-12 h-12 rounded-2xl bg-[var(--pi)] text-[var(--pit)] flex items-center justify-center mx-auto">
                    <KeyRound size={20} />
                  </div>
                  <div>
                    <h2 className="text-lg font-extrabold text-[var(--tx)]">{passcodeRequired.title}</h2>
                    <p className="text-xs text-[var(--sub)] mt-1">
                      Enter the passcode to open this space.
                    </p>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!passcodeInput.trim()) return;
                      fetchRoomDetail(passcodeRequired.roomCode, passcodeInput.trim());
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="password"
                      value={passcodeInput}
                      onChange={(e) => setPasscodeInput(e.target.value)}
                      placeholder="Passcode"
                      autoFocus
                      className="flex-1 h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--bd)] focus:border-[var(--primary)] outline-none text-sm text-[var(--tx)]"
                    />
                    <button
                      type="submit"
                      className="h-10 px-4 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold whitespace-nowrap shrink-0"
                    >
                      Unlock
                    </button>
                  </form>
                </div>
              )}

              {roomError && !passcodeRequired && (
                <div className="bg-[var(--sf)] border border-[var(--bd)] rounded-[28px] p-8 max-w-lg mx-auto text-center space-y-3">
                  <p className="text-base font-bold text-[var(--tx)]">{roomError}</p>
                  <p className="text-xs text-[var(--sub)] leading-relaxed">
                    Temp spaces automatically expire when their timer ends or when deleted by their owner.
                  </p>
                  {isAuthenticated ? (
                    <button
                      type="button"
                      onClick={openCreateModal}
                      className="h-9 px-4 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Plus size={14} />
                      <span>Create New Space</span>
                    </button>
                  ) : onNavigateLogin ? (
                    <button
                      type="button"
                      onClick={onNavigateLogin}
                      className="h-9 px-4 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <span>Sign in to Cloudyte</span>
                    </button>
                  ) : null}
                </div>
              )}

              {activeRoom && (
                <>
                  {/* Clean Space Header Card */}
                  <div className="bg-[var(--sf)] border border-[var(--bd)] rounded-[24px] p-5 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <h2 className="text-lg sm:text-xl font-extrabold text-[var(--tx)] truncate">
                          {activeRoom.title}
                        </h2>
                        {activeRoom.note && (
                          <p className="text-xs sm:text-sm text-[var(--sub)] break-words leading-relaxed">
                            {activeRoom.note}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--sub)] pt-0.5 tabular-nums">
                          <span>{accessModeLabel(activeRoom.accessMode)}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {activeRoom.fileCount} {activeRoom.fileCount === 1 ? 'file' : 'files'} ({formatBytes(activeRoom.usedBytes)})
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-medium text-[var(--tx)]">
                            <Clock size={12} />
                            {formatRemainingTime(activeRoom.expiresAt, nowMs)}
                          </span>
                          {activeRoom.storageMode === 'drive' && activeRoom.targetAccountName && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1">
                                <HardDrive size={12} />
                                {activeRoom.targetAccountName}
                              </span>
                            </>
                          )}
                          {activeRoom.hasPasscode && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1">
                                <Lock size={11} />
                                PIN locked
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {roomFiles.length > 0 && (activeRoom.accessMode !== 'upload_only' || activeRoom.isOwner) && (
                          <button
                            type="button"
                            onClick={handleDownloadAllZip}
                            className="h-9 px-3.5 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--tx)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                          >
                            <Archive size={14} />
                            <span>Download ZIP</span>
                          </button>
                        )}

                        {activeRoom.isOwner && (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteRoom(false);
                              setShowCliSnippet(false);
                              setIsSettingsModalOpen(true);
                            }}
                            className="h-9 px-3.5 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--tx)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                          >
                            <Settings2 size={14} />
                            <span>Manage</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {activeRoom.usedBytes > 0 && (
                      <div className="w-full h-1 rounded-full bg-[var(--bg)] overflow-hidden">
                        <div
                          className="h-full bg-[var(--primary)] transition-all duration-300"
                          style={{ width: `${capacityPct}%` }}
                        />
                      </div>
                    )}

                    {/* Clean One-Click Share Link Row */}
                    <div className="flex items-center gap-2 bg-[var(--bg)] border border-[var(--bd)] rounded-xl pl-3 pr-1.5 py-1.5">
                      <Link2 size={14} className="text-[var(--sub)] shrink-0" />
                      <input
                        type="text"
                        readOnly
                        value={publicShareUrl}
                        onFocus={(e) => e.currentTarget.select()}
                        className="flex-1 min-w-0 bg-transparent text-xs font-mono text-[var(--tx)] outline-none"
                      />
                      <a
                        href={publicShareUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-8 w-8 rounded-lg hover:bg-[var(--hover)] text-[var(--sub)] hover:text-[var(--tx)] inline-flex items-center justify-center shrink-0 transition-colors"
                        title="Open share link in new tab"
                      >
                        <ExternalLink size={13} />
                      </a>
                      <button
                        type="button"
                        onClick={() => handleCopyText(publicShareUrl, `room_${activeRoom.roomCode}`, 'Share link copied')}
                        className="h-8 px-3.5 rounded-lg bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                      >
                        {copiedId === `room_${activeRoom.roomCode}` ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copiedId === `room_${activeRoom.roomCode}` ? 'Copied' : 'Copy Link'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Clean Inviting Drag & Drop Upload Box */}
                  {canUpload && (
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsDraggingOver(true);
                      }}
                      onDragLeave={() => setIsDraggingOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setIsDraggingOver(false);
                        if (e.dataTransfer.files?.length) {
                          handleFilesSelected(e.dataTransfer.files);
                        }
                      }}
                      className={`bg-[var(--sf)] border-2 border-dashed rounded-[24px] p-5 sm:p-6 transition-colors ${
                        isDraggingOver ? 'border-[var(--primary)] bg-[var(--sel)]/35' : 'border-[var(--bd)]'
                      }`}
                    >
                      <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        className="hidden"
                        onChange={(e) => {
                          if (e.target.files?.length) {
                            handleFilesSelected(e.target.files);
                            e.target.value = '';
                          }
                        }}
                      />

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div
                          onClick={() => fileInputRef.current?.click()}
                          className="flex items-center gap-3.5 cursor-pointer flex-1 min-w-0"
                        >
                          <div className="w-11 h-11 rounded-2xl bg-[var(--pi)] text-[var(--pit)] flex items-center justify-center shrink-0">
                            <UploadCloud size={22} />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-[var(--tx)]">
                              Drop files here or click to upload
                            </p>
                            <p className="text-xs text-[var(--sub)] mt-0.5 tabular-nums">
                              Up to {formatBytes(activeRoom.maxFileBytes)} per file
                              {activeRoom.storageMode === 'drive' && activeRoom.targetAccountName
                                ? ` · Saves to ${activeRoom.targetAccountName}`
                                : ''}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="h-9 px-4 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-all active:scale-[0.98]"
                        >
                          <FolderUp size={14} />
                          <span>Choose Files</span>
                        </button>
                      </div>

                      {/* Subtle optional sender name for unauthenticated guests only */}
                      {!isAuthenticated && (
                        <div className="mt-3 pt-3 border-t border-[var(--bd)]/70 flex items-center gap-2">
                          <span className="text-xs text-[var(--sub)] whitespace-nowrap">Your name:</span>
                          <input
                            type="text"
                            value={senderLabel}
                            onChange={(e) => setSenderLabel(e.target.value)}
                            placeholder="Optional (shown beside uploaded files)"
                            maxLength={40}
                            className="flex-1 max-w-xs h-8 px-2.5 rounded-lg bg-[var(--bg)] border border-[var(--bd)] focus:border-[var(--primary)] outline-none text-xs text-[var(--tx)]"
                          />
                        </div>
                      )}

                      {uploadQueue.length > 0 && (
                        <div className="mt-4 pt-3 border-t border-[var(--bd)] space-y-2">
                          {uploadQueue.map((item) => (
                            <div key={item.id} className="flex items-center justify-between gap-3 text-xs">
                              <span className="truncate font-medium text-[var(--tx)] flex-1">{item.name}</span>
                              <span className="text-[var(--sub)] font-mono tabular-nums shrink-0">{formatBytes(item.size)}</span>
                              <div className="w-24 sm:w-28 h-1.5 rounded-full bg-[var(--bg)] overflow-hidden shrink-0">
                                <div
                                  className={`h-full transition-all ${
                                    item.status === 'failed'
                                      ? 'bg-rose-500'
                                      : item.status === 'completed'
                                      ? 'bg-emerald-500'
                                      : 'bg-[var(--primary)]'
                                  }`}
                                  style={{ width: `${item.percent}%` }}
                                />
                              </div>
                              <span className="w-14 text-right font-mono tabular-nums shrink-0 text-[var(--sub)]">
                                {item.status === 'failed' ? 'Failed' : `${item.percent}%`}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Files List */}
                  <div className="bg-[var(--sf)] border border-[var(--bd)] rounded-[24px] overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-[var(--bd)] flex items-center justify-between gap-3">
                      <h3 className="text-sm font-bold text-[var(--tx)] tabular-nums">
                        Files ({roomFiles.length})
                      </h3>
                      <button
                        type="button"
                        onClick={() => fetchRoomDetail(activeRoom.roomCode)}
                        className="text-xs font-semibold text-[var(--sub)] hover:text-[var(--tx)] inline-flex items-center gap-1.5 transition-colors"
                      >
                        <RefreshCw size={13} className={roomLoading ? 'animate-spin' : ''} />
                        <span>Refresh</span>
                      </button>
                    </div>

                    {filesHidden ? (
                      <div className="p-9 text-center text-xs text-[var(--sub)] space-y-2">
                        <ShieldCheck size={24} className="mx-auto text-[var(--primary)]" />
                        <p className="text-sm font-semibold text-[var(--tx)]">Private File Drop Inbox</p>
                        <p className="max-w-md mx-auto leading-relaxed">
                          Files uploaded here go privately to the owner and cannot be viewed by other visitors.
                        </p>
                      </div>
                    ) : roomFiles.length === 0 ? (
                      <div className="p-10 text-center space-y-2">
                        <FileIconLucide size={24} className="mx-auto text-[var(--sub)] opacity-55" />
                        <p className="text-sm font-semibold text-[var(--tx)]">No files uploaded yet</p>
                        <p className="text-xs text-[var(--sub)]">
                          {canUpload
                            ? 'Drop files above or copy the share link to receive files.'
                            : 'Waiting for the owner to add files.'}
                        </p>
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--bd)]">
                        {roomFiles.map((file) => {
                          const directUrl = `${window.location.origin}${file.downloadPath}`;
                          const canPreview = isPreviewableTempFile(file);
                          return (
                            <div
                              key={file.id}
                              className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[var(--hover)]/45 transition-colors"
                            >
                              <div className="flex items-center gap-3 min-w-0 flex-1">
                                <div className="w-10 h-10 rounded-xl bg-[var(--bg)] border border-[var(--bd)] flex items-center justify-center shrink-0">
                                  <FileIcon type={inferIconType(file.mimeType, file.name)} size="row" />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs sm:text-sm font-semibold text-[var(--tx)] truncate" title={file.name}>
                                    {file.name}
                                  </p>
                                  <p className="text-[11px] text-[var(--sub)] mt-0.5 tabular-nums flex flex-wrap items-center gap-x-2">
                                    <span>{formatBytes(file.size)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{file.uploadedByLabel}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatRelativeDate(file.createdAt)}</span>
                                    {file.downloadCount > 0 && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span>{file.downloadCount} dl</span>
                                      </>
                                    )}
                                  </p>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                {canPreview && (
                                  <button
                                    type="button"
                                    onClick={() => setPreviewFile(file)}
                                    className="h-8 px-2.5 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--tx)] inline-flex items-center gap-1.5 whitespace-nowrap"
                                    title="Preview file"
                                  >
                                    <Eye size={13} />
                                    <span>Preview</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => handleDownloadTempFile(file)}
                                  className="h-8 px-3 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                                  title="Download file"
                                >
                                  <Download size={13} />
                                  <span>Download</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleCopyText(directUrl, `dl_${file.id}`, 'Direct download link copied')}
                                  className="h-8 w-8 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-[var(--hover)] text-[var(--tx)] inline-flex items-center justify-center shrink-0"
                                  title="Copy direct download link"
                                  aria-label="Copy direct download link"
                                >
                                  {copiedId === `dl_${file.id}` ? <Check size={13} /> : <Copy size={13} />}
                                </button>

                                {isAuthenticated && availableAccounts.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setSaveTargetFile(file)}
                                    className="h-8 px-2.5 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--tx)] inline-flex items-center gap-1.5 whitespace-nowrap"
                                    title="Save permanently to your connected drive"
                                  >
                                    <Send size={12} />
                                    <span className="hidden md:inline">Save to Drive</span>
                                  </button>
                                )}

                                {activeRoom.isOwner && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteTempFile(file)}
                                    className="h-8 w-8 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-rose-500/10 text-rose-600 dark:text-rose-400 inline-flex items-center justify-center shrink-0"
                                    title="Remove file"
                                    aria-label="Remove file"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Sleek Create Temp Space Modal (matching ShareModal language) */}
      <AnimatePresence>
        {isCreateModalOpen && isAuthenticated && (
          <div className="fixed inset-0 z-[170] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => !creatingRoom && setIsCreateModalOpen(false)}
              className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
            />
            <motion.form
              onSubmit={handleCreateRoom}
              initial={{ scale: 0.94, opacity: 0, y: 12 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.94, opacity: 0, y: 12 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              className="relative z-10 bg-[var(--sf)] text-[var(--tx)] border border-[var(--bd)] rounded-[28px] shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden"
            >
              <div className="px-6 pt-5 pb-4 border-b border-[var(--bd)] flex items-start justify-between gap-4 shrink-0">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-[var(--pi)] text-[var(--pit)] flex items-center justify-center shrink-0">
                    <Link2 size={18} />
                  </div>
                  <div>
                    <h2 className="text-lg font-extrabold tracking-tight text-[var(--tx)]">
                      New Temp Space
                    </h2>
                    <p className="text-xs text-[var(--sub)] mt-0.5">
                      Creates a shareable link right away
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="p-2 rounded-full text-[var(--sub)] hover:text-[var(--tx)] hover:bg-[var(--bg)] transition-colors"
                  aria-label="Close"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-6 space-y-5 overflow-y-auto">
                <div>
                  <label className="block text-xs font-semibold text-[var(--sub)] mb-1.5">
                    Space Name
                  </label>
                  <input
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="e.g. Client Assets, Trip Photos"
                    maxLength={80}
                    autoFocus
                    className="w-full h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--bd)] focus:border-[var(--primary)] outline-none text-sm text-[var(--tx)]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--sub)] mb-1.5">
                    What can people do?
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {MODE_PRESETS.map((preset) => {
                      const selected = newAccessMode === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => setNewAccessMode(preset.id)}
                          className={`p-3 rounded-2xl border text-left transition-colors ${
                            selected
                              ? 'bg-[var(--pi)]/50 border-[var(--primary)] text-[var(--tx)]'
                              : 'bg-[var(--bg)] border-[var(--bd)] hover:border-[var(--sub)]/50'
                          }`}
                        >
                          <div className={`mb-1 ${selected ? 'text-[var(--primary)]' : 'text-[var(--sub)]'}`}>
                            {preset.icon}
                          </div>
                          <div className="text-xs font-bold text-[var(--tx)]">{preset.title}</div>
                          <div className="text-[11px] text-[var(--sub)] mt-0.5 leading-snug">
                            {preset.shortDesc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--sub)] mb-1.5">
                    Expires in
                  </label>
                  <div className="grid grid-cols-5 gap-1.5">
                    {TTL_OPTIONS.map((opt) => (
                      <button
                        key={opt.hours}
                        type="button"
                        onClick={() => setNewTtlHours(opt.hours)}
                        className={`h-9 rounded-xl text-xs font-semibold border transition-colors ${
                          newTtlHours === opt.hours
                            ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)]'
                            : 'bg-[var(--bg)] border-[var(--bd)] text-[var(--sub)] hover:text-[var(--tx)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Collapsible Advanced Options */}
                <div className="pt-1 border-t border-[var(--bd)]">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedCreate((prev) => !prev)}
                    className="w-full py-2 flex items-center justify-between text-xs font-semibold text-[var(--sub)] hover:text-[var(--tx)] transition-colors"
                  >
                    <span>More options (Drive storage, PIN lock, note)</span>
                    <ChevronDown
                      size={15}
                      className={`transition-transform ${showAdvancedCreate ? 'rotate-180' : ''}`}
                    />
                  </button>

                  {showAdvancedCreate && (
                    <div className="pt-3 space-y-4">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--sub)] mb-1.5">
                          Save uploaded files in
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setStorageChoice('temp_disk');
                              setNewTargetAccountId('');
                            }}
                            className={`h-9 px-3 rounded-xl border text-xs font-semibold transition-colors ${
                              storageChoice === 'temp_disk'
                                ? 'bg-[var(--pi)] border-[var(--primary)] text-[var(--pit)]'
                                : 'bg-[var(--bg)] border-[var(--bd)] text-[var(--sub)]'
                            }`}
                          >
                            Temp Cloud (1 GB)
                          </button>
                          <button
                            type="button"
                            disabled={availableAccounts.length === 0}
                            onClick={() => setStorageChoice('drive')}
                            className={`h-9 px-3 rounded-xl border text-xs font-semibold transition-colors disabled:opacity-45 ${
                              storageChoice === 'drive'
                                ? 'bg-[var(--pi)] border-[var(--primary)] text-[var(--pit)]'
                                : 'bg-[var(--bg)] border-[var(--bd)] text-[var(--sub)]'
                            }`}
                          >
                            My Drive (20 GB)
                          </button>
                        </div>

                        {storageChoice === 'drive' && availableAccounts.length > 0 && (
                          <div className="mt-3 space-y-2.5">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <select
                                value={newTargetAccountId}
                                onChange={(e) => setNewTargetAccountId(e.target.value)}
                                className="h-9 px-3 rounded-xl bg-[var(--bg)] border border-[var(--bd)] text-xs text-[var(--tx)] outline-none"
                              >
                                {availableAccounts.map((acc) => (
                                  <option key={acc.id} value={acc.id}>
                                    {formatDriveOptionLabel(acc)}
                                  </option>
                                ))}
                              </select>
                              <select
                                value={newTargetFolderId}
                                onChange={(e) => setNewTargetFolderId(e.target.value)}
                                disabled={createFoldersLoading}
                                className="h-9 px-3 rounded-xl bg-[var(--bg)] border border-[var(--bd)] text-xs text-[var(--tx)] outline-none disabled:opacity-60"
                              >
                                <option value="root">{createFoldersLoading ? 'Loading folders...' : 'Root folder'}</option>
                                {createFolders.map((folder) => (
                                  <option key={folder.id} value={folder.id}>
                                    {folder.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <label className="inline-flex items-center gap-2 text-xs text-[var(--sub)] cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={keepFilesOnExpire}
                                onChange={(e) => setKeepFilesOnExpire(e.target.checked)}
                                className="rounded border-[var(--bd)] accent-[var(--primary)]"
                              />
                              <span>Keep uploaded files in my Drive after link expires</span>
                            </label>
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-[var(--sub)] mb-1">Passcode (optional)</label>
                          <input
                            type="password"
                            value={newPasscode}
                            onChange={(e) => setNewPasscode(e.target.value)}
                            placeholder="Optional PIN"
                            maxLength={64}
                            className="w-full h-9 px-3 rounded-xl bg-[var(--bg)] border border-[var(--bd)] focus:border-[var(--primary)] outline-none text-xs text-[var(--tx)]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[var(--sub)] mb-1">Note (optional)</label>
                          <input
                            type="text"
                            value={newNote}
                            onChange={(e) => setNewNote(e.target.value)}
                            placeholder="Message for visitors"
                            maxLength={400}
                            className="w-full h-9 px-3 rounded-xl bg-[var(--bg)] border border-[var(--bd)] focus:border-[var(--primary)] outline-none text-xs text-[var(--tx)]"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="px-6 py-4 border-t border-[var(--bd)] flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="h-10 px-4 rounded-xl border border-[var(--bd)] text-xs font-semibold text-[var(--sub)] hover:text-[var(--tx)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingRoom}
                  className="h-10 px-5 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-50"
                >
                  {creatingRoom ? <RefreshCw size={14} className="animate-spin" /> : <Plus size={14} />}
                  <span>Create &amp; Copy Link</span>
                </button>
              </div>
            </motion.form>
          </div>
        )}
      </AnimatePresence>

      {/* Open Share Code Modal */}
      <AnimatePresence>
        {isJoinModalOpen && (
          <div className="fixed inset-0 z-[170] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsJoinModalOpen(false)}
              className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
            />
            <motion.form
              onSubmit={handleJoinByInput}
              initial={{ scale: 0.94, opacity: 0, y: 12 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.94, opacity: 0, y: 12 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              className="relative z-10 bg-[var(--sf)] text-[var(--tx)] border border-[var(--bd)] rounded-[28px] shadow-2xl w-full max-w-sm p-6 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-base font-extrabold text-[var(--tx)]">Open Shared Space</h2>
                <button
                  type="button"
                  onClick={() => setIsJoinModalOpen(false)}
                  className="p-1.5 rounded-full text-[var(--sub)] hover:text-[var(--tx)] hover:bg-[var(--bg)]"
                >
                  <X size={16} />
                </button>
              </div>
              <p className="text-xs text-[var(--sub)]">
                Paste a <span className="font-mono">/drop/...</span> link or space code shared with you.
              </p>
              <input
                type="text"
                value={joinCodeInput}
                onChange={(e) => setJoinCodeInput(e.target.value)}
                placeholder="Paste link or space code"
                autoFocus
                className="w-full h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--bd)] focus:border-[var(--primary)] outline-none text-sm text-[var(--tx)]"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsJoinModalOpen(false)}
                  className="h-9 px-4 rounded-xl border border-[var(--bd)] text-xs font-semibold text-[var(--sub)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-9 px-4 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold"
                >
                  Open Space
                </button>
              </div>
            </motion.form>
          </div>
        )}
      </AnimatePresence>

      {/* Owner Space Settings Modal */}
      <AnimatePresence>
        {isSettingsModalOpen && activeRoom && activeRoom.isOwner && (
          <div className="fixed inset-0 z-[170] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsSettingsModalOpen(false)}
              className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ scale: 0.94, opacity: 0, y: 12 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.94, opacity: 0, y: 12 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              className="relative z-10 bg-[var(--sf)] text-[var(--tx)] border border-[var(--bd)] rounded-[28px] shadow-2xl w-full max-w-md p-6 space-y-5"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-extrabold text-[var(--tx)]">Manage Temp Space</h2>
                  <p className="text-xs text-[var(--sub)] truncate max-w-[260px]">{activeRoom.title}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsSettingsModalOpen(false)}
                  className="p-2 rounded-full text-[var(--sub)] hover:text-[var(--tx)] hover:bg-[var(--bg)]"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[var(--sub)]">Visitor Permissions</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    { id: 'both', label: 'Share & Collect' },
                    { id: 'upload_only', label: 'Collect Only' },
                    { id: 'download_only', label: 'Download Only' },
                  ] as const).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={updatingRoom}
                      onClick={() => handleUpdateRoom({ accessMode: opt.id }, `Permissions set to ${opt.label}`)}
                      className={`h-9 px-2 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
                        activeRoom.accessMode === opt.id
                          ? 'bg-[var(--pi)] border-[var(--primary)] text-[var(--pit)]'
                          : 'bg-[var(--bg)] border-[var(--bd)] text-[var(--sub)] hover:text-[var(--tx)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[var(--sub)]">Reset Expiry Timer</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { hours: 24, label: '24 hours' },
                    { hours: 72, label: '3 days' },
                    { hours: 168, label: '7 days' },
                  ].map((opt) => (
                    <button
                      key={opt.hours}
                      type="button"
                      disabled={updatingRoom}
                      onClick={() => handleUpdateRoom({ ttlHours: opt.hours }, `Expiry set to ${opt.label} from now`)}
                      className="h-9 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--tx)]"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleUpdateRoom(
                    { passcode: editPasscodeInput.trim() },
                    editPasscodeInput.trim() ? 'Passcode updated' : 'Passcode removed'
                  );
                  setEditPasscodeInput('');
                }}
                className="space-y-1.5"
              >
                <label className="block text-xs font-semibold text-[var(--sub)]">Passcode Lock</label>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={editPasscodeInput}
                    onChange={(e) => setEditPasscodeInput(e.target.value)}
                    placeholder={activeRoom.hasPasscode ? 'New passcode (blank to remove)' : 'Add optional passcode'}
                    maxLength={64}
                    className="flex-1 h-9 px-3 rounded-xl bg-[var(--bg)] border border-[var(--bd)] focus:border-[var(--primary)] outline-none text-xs text-[var(--tx)]"
                  />
                  <button
                    type="submit"
                    disabled={updatingRoom}
                    className="h-9 px-3.5 rounded-xl border border-[var(--bd)] bg-[var(--bg)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--tx)] whitespace-nowrap"
                  >
                    {editPasscodeInput.trim() ? 'Save PIN' : activeRoom.hasPasscode ? 'Remove' : 'Set PIN'}
                  </button>
                </div>
              </form>

              {/* Quiet Terminal Snippet Toggle */}
              <div className="pt-2 border-t border-[var(--bd)] space-y-2">
                <button
                  type="button"
                  onClick={() => setShowCliSnippet((prev) => !prev)}
                  className="text-xs font-medium text-[var(--sub)] hover:text-[var(--tx)] inline-flex items-center gap-1.5"
                >
                  <Terminal size={13} />
                  <span>{showCliSnippet ? 'Hide curl upload command' : 'Show curl upload command'}</span>
                </button>
                {showCliSnippet && (
                  <div className="p-3 rounded-xl bg-[var(--bg)] border border-[var(--bd)] space-y-1.5">
                    <pre className="font-mono text-[11px] text-[var(--tx)] overflow-x-auto leading-relaxed">
                      {`curl -F "file=@./file.zip" "${window.location.origin}/api/temp-rooms/${activeRoom.roomCode}/upload"`}
                    </pre>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyText(
                          `curl -F "file=@./file.zip" "${window.location.origin}/api/temp-rooms/${activeRoom.roomCode}/upload"`,
                          `cli_${activeRoom.roomCode}`,
                          'Command copied'
                        )
                      }
                      className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                    >
                      Copy command
                    </button>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-[var(--bd)] flex items-center justify-between gap-2">
                {!confirmDeleteRoom ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteRoom(true)}
                    className="h-9 px-3.5 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/15 text-xs font-semibold text-rose-600 dark:text-rose-400 inline-flex items-center gap-1.5"
                  >
                    <Trash2 size={13} />
                    <span>Delete Space</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleDeleteRoom}
                      className="h-9 px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteRoom(false)}
                      className="h-9 px-3 rounded-xl border border-[var(--bd)] text-xs text-[var(--sub)]"
                    >
                      Cancel
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setIsSettingsModalOpen(false)}
                  className="h-9 px-4 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold"
                >
                  Done
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Media / PDF Preview Modal */}
      {previewFile && activeRoom && (
        <div
          className="fixed inset-0 z-[180] bg-slate-950/85 backdrop-blur-sm flex flex-col"
          onClick={() => setPreviewFile(null)}
        >
          <div
            className="h-14 px-4 sm:px-6 flex items-center justify-between gap-4 border-b border-white/10 text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">{previewFile.name}</p>
              <p className="text-[11px] text-white/65 tabular-nums">{formatBytes(previewFile.size)}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleDownloadTempFile(previewFile)}
                className="h-9 px-3.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Download size={14} />
                <span>Download</span>
              </button>
              <button
                type="button"
                onClick={() => setPreviewFile(null)}
                className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center"
                aria-label="Close preview"
              >
                <X size={17} />
              </button>
            </div>
          </div>

          <div
            className="flex-1 flex items-center justify-center p-4 sm:p-8 min-h-0"
            onClick={(e) => e.stopPropagation()}
          >
            {previewFile.mimeType.startsWith('image/') ? (
              <img
                src={`${previewFile.downloadPath}?preview=1`}
                alt={previewFile.name}
                className="max-w-full max-h-[82vh] object-contain rounded-xl shadow-2xl"
              />
            ) : previewFile.mimeType.startsWith('video/') ? (
              <video
                src={`${previewFile.downloadPath}?preview=1`}
                controls
                className="max-w-full max-h-[82vh] rounded-xl shadow-2xl bg-black"
              />
            ) : previewFile.mimeType.startsWith('audio/') ? (
              <div className="bg-[var(--sf)] border border-[var(--bd)] rounded-2xl p-6 w-full max-w-md space-y-3 text-center">
                <p className="text-sm font-semibold text-[var(--tx)] truncate">{previewFile.name}</p>
                <audio src={`${previewFile.downloadPath}?preview=1`} controls className="w-full" />
              </div>
            ) : (
              <iframe
                src={`${previewFile.downloadPath}?preview=1`}
                title={previewFile.name}
                className="w-full max-w-4xl h-[82vh] rounded-xl bg-white border border-white/15"
              />
            )}
          </div>
        </div>
      )}

      {/* Save-to-Drive Modal */}
      {saveTargetFile && (
        <div className="fixed inset-0 z-[170] flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <form
            onSubmit={handleSaveToDrive}
            className="w-full max-w-md bg-[var(--sf)] border border-[var(--bd)] rounded-[28px] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-[var(--tx)]">Save to Cloud Drive</h3>
              <button
                type="button"
                onClick={() => setSaveTargetFile(null)}
                className="p-2 rounded-full text-[var(--sub)] hover:text-[var(--tx)] hover:bg-[var(--bg)]"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-xs text-[var(--sub)] truncate tabular-nums">
              <span className="font-semibold text-[var(--tx)]">{saveTargetFile.name}</span> · {formatBytes(saveTargetFile.size)}
            </p>
            <div>
              <label className="block text-xs font-semibold text-[var(--sub)] mb-1.5">Destination drive</label>
              <select
                value={saveTargetAccountId}
                onChange={(e) => setSaveTargetAccountId(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-[var(--bg)] border border-[var(--bd)] text-sm text-[var(--tx)] outline-none"
              >
                {availableAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {formatDriveOptionLabel(acc)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--sub)] mb-1.5">Destination folder</label>
              <select
                value={saveTargetFolderId}
                onChange={(e) => setSaveTargetFolderId(e.target.value)}
                disabled={saveFoldersLoading}
                className="w-full h-10 px-3 rounded-xl bg-[var(--bg)] border border-[var(--bd)] text-sm text-[var(--tx)] outline-none disabled:opacity-60"
              >
                <option value="root">{saveFoldersLoading ? 'Loading folders...' : 'Root (Top level)'}</option>
                {saveFolders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSaveTargetFile(null)}
                className="h-9 px-4 rounded-xl border border-[var(--bd)] text-xs font-semibold text-[var(--tx)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingToDrive || !saveTargetAccountId}
                className="h-9 px-4 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {savingToDrive ? <RefreshCw size={13} className="animate-spin" /> : <Send size={13} />}
                <span>Save to Drive</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
