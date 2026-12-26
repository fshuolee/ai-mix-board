import { expandImageVariantNodes, restoreImageVariantNodes } from '../utils/imageVariants';
import { ProjectMetadata, CanvasNode, ImageNode, VideoNode } from '../types';
import {
  getImage,
  storeImage,
  deleteImage,
  calculateBlobHash,
  getFileIdByHash,
  isDriveFileId,
  associateDriveFileId,
} from './dbService';
import { createProjectSpreadsheet } from './googleSheetsService';
import { refreshGoogleToken } from './googleAuthService';
import { fetchImageBlob } from './corsProxyService';

const ROOT_FOLDER_NAME = 'ai-mix-board';

/**
 * Helper to call Google Drive API with Bearer token authentication
 */
async function driveFetch(
  url: string,
  token: string,
  options: RequestInit = {},
  hasRetried = false
): Promise<Response> {
  const headers = {
    Authorization: `Bearer ${token}`,
    ...(options.headers || {}),
  };

  const response = await fetch(url, { ...options, headers });

  // If unauthorized and hasn't retried, attempt silent token refresh and retry
  if (response.status === 401 && !hasRetried) {
    try {
      const refreshedToken = await refreshGoogleToken();
      if (refreshedToken) {
        return driveFetch(url, refreshedToken, options, true);
      }
    } catch (refreshErr) {
      console.warn('Failed to refresh token after 401 in driveFetch:', refreshErr);
    }
  }

  if (!response.ok) {
    const errorText = await response.text();
    let errorJson: any;
    try {
      errorJson = JSON.parse(errorText);
    } catch {
      // not json
    }
    const message =
      errorJson?.error?.message ||
      `Google Drive API Error (${response.status}): ${response.statusText}`;
    const err = new Error(message) as any;
    err.status = response.status;
    throw err;
  }
  return response;
}

/**
 * Ensure root folder 'ai-mix-board' exists in user's Drive.
 */
export async function ensureRootFolder(token: string): Promise<string> {
  const query = `name = '${ROOT_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and 'root' in parents and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
    query
  )}&fields=files(id, name, webViewLink)&spaces=drive`;

  const res = await driveFetch(url, token);
  const data = await res.json();

  if (data.files && data.files.length > 0) {
    return data.files[0].id;
  }

  // Create root folder if not found
  const createRes = await driveFetch('https://www.googleapis.com/drive/v3/files', token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: ROOT_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['root'],
    }),
  });

  const created = await createRes.json();
  return created.id;
}

/**
 * List all projects under 'ai-mix-board/'
 */
export async function listProjects(token: string): Promise<ProjectMetadata[]> {
  const rootFolderId = await ensureRootFolder(token);

  const query = `'${rootFolderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
    query
  )}&fields=files(id, name, webViewLink, createdTime, modifiedTime)&orderBy=modifiedTime desc`;

  const res = await driveFetch(url, token);
  const data = await res.json();

  const folders: any[] = data.files || [];
  const projects: ProjectMetadata[] = [];

  for (const folder of folders) {
    // Find spreadsheet and assets folder in this project folder
    const childQuery = `'${folder.id}' in parents and trashed = false`;
    const childUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      childQuery
    )}&fields=files(id, name, mimeType, webViewLink)`;

    try {
      const childRes = await driveFetch(childUrl, token);
      const childData = await childRes.json();
      const children: any[] = childData.files || [];

      const sheetFile = children.find(
        f => f.mimeType === 'application/vnd.google-apps.spreadsheet'
      );
      const assetsFolder = children.find(
        f =>
          f.mimeType === 'application/vnd.google-apps.folder' && f.name.toLowerCase() === 'assets'
      );

      projects.push({
        id: folder.id,
        name: folder.name,
        folderId: folder.id,
        spreadsheetId: sheetFile ? sheetFile.id : '',
        assetsFolderId: assetsFolder ? assetsFolder.id : undefined,
        webViewLink: folder.webViewLink,
        sheetViewLink: sheetFile ? sheetFile.webViewLink : undefined,
        createdAt: folder.createdTime,
        updatedAt: folder.modifiedTime,
      });
    } catch (e) {
      console.warn(`Error loading contents for folder ${folder.name}:`, e);
      projects.push({
        id: folder.id,
        name: folder.name,
        folderId: folder.id,
        spreadsheetId: '',
        webViewLink: folder.webViewLink,
        createdAt: folder.createdTime,
        updatedAt: folder.modifiedTime,
      });
    }
  }

  return projects;
}

/**
 * Ensure a project has an assets folder
 */
export async function ensureAssetsFolder(token: string, projectFolderId: string): Promise<string> {
  const query = `'${projectFolderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and name = 'assets' and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
    query
  )}&fields=files(id, name)`;

  const res = await driveFetch(url, token);
  const data = await res.json();
  if (data.files && data.files.length > 0) {
    return data.files[0].id;
  }

  const createRes = await driveFetch('https://www.googleapis.com/drive/v3/files', token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'assets',
      mimeType: 'application/vnd.google-apps.folder',
      parents: [projectFolderId],
    }),
  });

  const created = await createRes.json();
  return created.id;
}

/**
 * Create a new project folder + assets folder + Google Sheet
 */
export async function createProject(
  token: string,
  projectName: string
): Promise<ProjectMetadata> {
  const cleanName = projectName.trim() || '未命名畫布專案';
  const rootFolderId = await ensureRootFolder(token);

  // 1. Create project folder under ai-mix-board/
  const folderRes = await driveFetch('https://www.googleapis.com/drive/v3/files', token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: cleanName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [rootFolderId],
    }),
  });
  const projectFolder = await folderRes.json();

  // 2. Create assets folder inside project folder
  const assetsFolderId = await ensureAssetsFolder(token, projectFolder.id);

  // 3. Create Google Sheet inside project folder
  const { spreadsheetId, sheetViewLink } = await createProjectSpreadsheet(
    token,
    projectFolder.id,
    cleanName
  );

  return {
    id: projectFolder.id,
    name: cleanName,
    folderId: projectFolder.id,
    spreadsheetId,
    assetsFolderId,
    webViewLink: projectFolder.webViewLink,
    sheetViewLink,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Upload an image asset to Google Drive under the project's assets folder.
 * Uses binary multipart/related to optimize memory and upload throughput.
 */
export async function uploadAssetToDrive(
  token: string,
  targetFolderId: string,
  blob: Blob,
  fileName: string
): Promise<{ fileId: string; name: string; webViewLink?: string; thumbnailLink?: string }> {
  const blobHash = await calculateBlobHash(blob);
  const existingFileId = await getFileIdByHash(blobHash);
  if (existingFileId && isDriveFileId(existingFileId)) {
    try {
      // Verify the file actually still exists in Drive and hasn't been deleted or trashed
      const existingRes = await driveFetch(
        `https://www.googleapis.com/drive/v3/files/${existingFileId}?fields=id,trashed`,
        token
      );
      const existingMeta = await existingRes.json();
      if (existingMeta?.id && !existingMeta?.trashed) {
        return {
          fileId: existingFileId,
          name: fileName,
          webViewLink: `https://drive.google.com/file/d/${existingFileId}/view`,
        };
      }
      console.warn(`Hash match found for ${existingFileId}, but file is trashed in Drive. Proceeding to re-upload.`);
    } catch (err: any) {
      if (err.status === 404 || (err.message && err.message.toLowerCase().includes('not found'))) {
        console.warn(`Hash match found for ${existingFileId}, but file is missing from Drive. Proceeding to re-upload.`);
        // Note: We don't return here, let it fall through and upload a new one!
      } else {
        throw err; // Other errors (like 401/403) should still fail the upload
      }
    }
  }

  const boundary = `-------AIMixBoard${Date.now()}`;
  const mimeType = blob.type || 'image/png';

  const metadata = {
    name: fileName,
    mimeType,
    parents: [targetFolderId],
  };

  const headerPart =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    `\r\n--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`;

  const footerPart = `\r\n--${boundary}--`;

  const multipartBlob = new Blob([headerPart, blob, footerPart], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const res = await driveFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,thumbnailLink',
    token,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBlob,
    }
  );

  const fileData = await res.json();

  // Cache locally in IndexedDB with confirmed Google Drive file ID
  await storeImage(fileData.id, blob, blobHash, true);
  await associateDriveFileId(fileData.id, blobHash, blob);

  return {
    fileId: fileData.id,
    name: fileData.name,
    webViewLink: fileData.webViewLink,
    thumbnailLink: fileData.thumbnailLink,
  };
}

/**
 * Fetch image asset blob from Google Drive API, with local IndexedDB caching.
 */
const MAX_CONCURRENT_DRIVE_DOWNLOADS = 6;
let activeDriveDownloads = 0;
const driveDownloadQueue: Array<() => void> = [];
const inFlightDriveDownloads = new Map<string, Promise<Blob | null>>();

function acquireDriveDownloadSlot(): Promise<void> {
  if (activeDriveDownloads < MAX_CONCURRENT_DRIVE_DOWNLOADS) {
    activeDriveDownloads++;
    return Promise.resolve();
  }
  return new Promise(resolve => {
    driveDownloadQueue.push(() => {
      activeDriveDownloads++;
      resolve();
    });
  });
}

function releaseDriveDownloadSlot(): void {
  activeDriveDownloads = Math.max(0, activeDriveDownloads - 1);
  const next = driveDownloadQueue.shift();
  if (next) next();
}

function isRetryableDriveError(err: any): boolean {
  const status = err?.status;
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = String(err?.message || '').toLowerCase();
  if (status === 403 && (msg.includes('rate') || msg.includes('limit') || msg.includes('quota'))) {
    return true;
  }
  return err instanceof TypeError || msg.includes('failed to fetch') || msg.includes('network');
}

async function fetchDriveMediaBlobWithRetry(token: string, fileId: string): Promise<Blob> {
  let lastErr: any;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await driveFetch(
        `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
        token
      );
      return await res.blob();
    } catch (err: any) {
      lastErr = err;
      if (attempt < 2 && isRetryableDriveError(err)) {
        const delay = 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
        await new Promise(r => setTimeout(r, delay));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export async function getAssetBlobFromDrive(token: string, fileId: string): Promise<Blob | null> {
  // Check local IndexedDB cache first
  try {
    const cached = await getImage(fileId);
    if (cached) {
      return cached;
    }
  } catch (e) {
    console.warn('Cache lookup failed for fileId', fileId, e);
  }

  // Guard against bogus local temp IDs that aren't genuine Drive file IDs
  if (!isDriveFileId(fileId)) {
    return null;
  }

  // Deduplicate concurrent downloads of the same Drive file across duplicate nodes
  const existingPromise = inFlightDriveDownloads.get(fileId);
  if (existingPromise) {
    return existingPromise;
  }

  const downloadPromise = (async (): Promise<Blob | null> => {
    await acquireDriveDownloadSlot();
    try {
      const cachedAfterWait = await getImage(fileId).catch(() => null);
      if (cachedAfterWait) return cachedAfterWait;

      const blob = await fetchDriveMediaBlobWithRetry(token, fileId);
      // Cache in IndexedDB for subsequent requests
      await storeImage(fileId, blob, undefined, true);
      return blob;
    } catch (err: any) {
      if (err.status === 404 || (err.message && err.message.toLowerCase().includes('not found'))) {
        console.warn(`Asset ${fileId} not found in Drive (404). Attempting fallback to Drive快取檔案...`);
        try {
          const shortId = fileId.slice(0, 8);
          const q = `name contains 'Drive快取檔案 (${shortId}' and trashed = false`;
          const searchRes = await driveFetch(
            `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`,
            token
          );
          const searchData = await searchRes.json();
          if (searchData.files && searchData.files.length > 0) {
            const fallbackId = searchData.files[0].id;
            const blob = await fetchDriveMediaBlobWithRetry(token, fallbackId);
            await storeImage(fileId, blob, undefined, true);
            await storeImage(fallbackId, blob, undefined, true);
            return blob;
          }
        } catch (fallbackErr) {
          console.warn('Fallback search failed for asset:', fileId, fallbackErr);
        }
      } else {
        console.error(`Failed to download asset ${fileId} from Drive:`, err);
      }
      return null;
    } finally {
      releaseDriveDownloadSlot();
      inFlightDriveDownloads.delete(fileId);
    }
  })();

  inFlightDriveDownloads.set(fileId, downloadPromise);
  return downloadPromise;
}

/**
 * Find parent folder of a Google Drive file (e.g., spreadsheet)
 */
export async function getFileParentFolderId(token: string, fileId: string): Promise<string | null> {
  try {
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?fields=parents`,
      token
    );
    const data = await res.json();
    if (data.parents && data.parents.length > 0) {
      return data.parents[0];
    }
  } catch (e) {
    console.warn('Could not get parent folder for file', fileId, e);
  }
  return null;
}

/**
 * Scan all image nodes on the canvas that are currently only stored locally
 * (i.e. having local IDs like timestamp or gen_*), retrieve their blobs from IndexedDB,
 * upload them to the project's Google Drive assets folder, and return the updated nodes.
 */
function getDriveSyncFailureMessage(error: any): string {
  const message = error?.message || String(error || '');
  if (/storage quota|quota has been exceeded/i.test(message)) {
    return 'Google Drive 儲存空間已滿，請先清理雲端空間或切換到另一個 Google 帳號再重試。';
  }
  if (/permission|forbidden|insufficient.*permission|access.*denied|not have permission/i.test(message)) {
    return 'Google Drive 權限不足，請重新登入並確認此專案資料夾與 Google Sheet 可被存取。';
  }
  return message || 'Google Drive 同步失敗，請確認 Google Drive 權限與可用空間。';
}

async function listActiveDriveFileIdsInFolder(token: string, folderId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  let pageToken: string | undefined;
  do {
    const query = `'${folderId}' in parents and trashed = false`;
    const url =
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}` +
      `&fields=nextPageToken,files(id)&pageSize=1000&spaces=drive` +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
    const res = await driveFetch(url, token);
    const data = await res.json();
    for (const f of data.files || []) {
      if (f?.id) ids.add(f.id);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);
  return ids;
}

async function isDriveFileAccessible(token: string, fileId: string): Promise<boolean> {
  try {
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,trashed`,
      token
    );
    const data = await res.json();
    return Boolean(data?.id && !data?.trashed);
  } catch {
    return false;
  }
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob | null> {
  try {
    const res = await fetch(dataUrl);
    return await res.blob();
  } catch {
    return null;
  }
}

/** Sync every retained variant, including versions that are not currently shown on the board. */
export async function syncUnuploadedImageNodes(
  token: string,
  projectFolderId: string,
  assetsFolderId: string | undefined,
  nodes: CanvasNode[],
  onProgress?: (synced: number, total: number) => void,
  options?: { forceVerifyDrive?: boolean }
): Promise<{ updatedNodes: CanvasNode[]; syncedCount: number; failedCount: number; resolvedAssetsFolderId: string }> {
  const result = await syncUnuploadedMediaNodes(
    token,
    projectFolderId,
    assetsFolderId,
    expandImageVariantNodes(nodes),
    onProgress,
    options
  );
  return { ...result, updatedNodes: restoreImageVariantNodes(nodes, result.updatedNodes) };
}

async function syncUnuploadedMediaNodes(
  token: string,
  projectFolderId: string,
  assetsFolderId: string | undefined,
  nodes: CanvasNode[],
  onProgress?: (synced: number, total: number) => void,
  options?: { forceVerifyDrive?: boolean }
): Promise<{ updatedNodes: CanvasNode[]; syncedCount: number; failedCount: number; resolvedAssetsFolderId: string }> {
  const forceVerify = Boolean(options?.forceVerifyDrive);
  const resolvedAssetsFolderId = assetsFolderId || (await ensureAssetsFolder(token, projectFolderId));

  // When manually triggered (forceVerify), check which Drive file IDs actually exist & are not trashed
  let knownLiveDriveIds: Set<string> | null = null;
  const externalDriveCheckCache = new Map<string, boolean>();
  if (forceVerify) {
    knownLiveDriveIds = new Set<string>();
    const [assetIds, rootIds] = await Promise.all([
      listActiveDriveFileIdsInFolder(token, resolvedAssetsFolderId).catch(() => new Set<string>()),
      listActiveDriveFileIdsInFolder(token, projectFolderId).catch(() => new Set<string>()),
    ]);
    assetIds.forEach(id => knownLiveDriveIds!.add(id));
    rootIds.forEach(id => knownLiveDriveIds!.add(id));
  }

  // 1. Identify media nodes (image or video) that need Drive upload or repair
  const pendingNodes: (ImageNode | VideoNode)[] = [];
  for (const n of nodes) {
    if (n.type !== 'image' && n.type !== 'video') continue;
    if (n.status === 'generating') continue;

    // In background auto-sync, skip errored nodes to avoid infinite retry loops;
    // in manual sync (forceVerify), retry errored nodes if we can locate a local blob!
    if (n.status === 'error' && !forceVerify) continue;

    const hasValidId = Boolean(n.driveFileId && isDriveFileId(n.driveFileId));
    if (!hasValidId) {
      pendingNodes.push(n);
      continue;
    }

    if (forceVerify && knownLiveDriveIds && n.driveFileId) {
      if (knownLiveDriveIds.has(n.driveFileId)) {
        continue;
      }
      // File isn't in project folders — verify if it exists & isn't trashed elsewhere in Drive
      let accessible = externalDriveCheckCache.get(n.driveFileId);
      if (accessible === undefined) {
        accessible = await isDriveFileAccessible(token, n.driveFileId);
        externalDriveCheckCache.set(n.driveFileId, accessible);
      }
      if (!accessible) {
        console.warn(`[Drive Sync] Node ${n.id} references missing/trashed Drive file ${n.driveFileId}; queuing re-upload from local cache.`);
        pendingNodes.push(n);
      }
    }
  }

  if (pendingNodes.length === 0) {
    return { updatedNodes: nodes, syncedCount: 0, failedCount: 0, resolvedAssetsFolderId };
  }

  const replacements = new Map<string, { driveFileId?: string; driveViewLink?: string; status?: 'error'; errorMessage?: string }>();
  let synced = 0;
  let failed = 0;

  for (const mediaNode of pendingNodes) {
    try {
      const candidateKeys = Array.from(
        new Set(
          [mediaNode.driveFileId, mediaNode.content, mediaNode.id].filter(
            (k): k is string => Boolean(k && !k.startsWith('http://') && !k.startsWith('https://') && !k.startsWith('data:'))
          )
        )
      );

      let blob: Blob | null = null;
      for (const key of candidateKeys) {
        blob = await getImage(key);
        if (blob) break;
      }

      // Support data: URLs directly
      if (!blob && mediaNode.content?.startsWith('data:')) {
        blob = await dataUrlToBlob(mediaNode.content);
      }

      // In manual sync (forceVerify), also try downloading external http(s) URLs (e.g. Atlas Cloud)
      if (
        !blob &&
        forceVerify &&
        mediaNode.content &&
        (mediaNode.content.startsWith('http://') || mediaNode.content.startsWith('https://')) &&
        !mediaNode.content.includes('drive.google.com/file/')
      ) {
        blob = await fetchImageBlob(mediaNode.content).catch(() => null);
      }

      if (!blob) {
        const isExternalUrl =
          (mediaNode.content && (mediaNode.content.startsWith('http://') || mediaNode.content.startsWith('https://'))) ||
          (mediaNode.driveViewLink && (mediaNode.driveViewLink.startsWith('http://') || mediaNode.driveViewLink.startsWith('https://')));

        if (isExternalUrl && !forceVerify) {
          continue;
        }

        failed++;
        console.warn(`[Drive Sync] Blob not found locally for node ${mediaNode.id}. Marking as error to prevent infinite sync loop.`);
        if (!forceVerify || !mediaNode.driveFileId) {
          replacements.set(mediaNode.id, { status: 'error' });
        }
        continue;
      }

      const defaultExt = mediaNode.type === 'video' ? '.mp4' : '.png';
      const fileName = mediaNode.originalFileName || `asset_${mediaNode.id}${defaultExt}`;
      const uploaded = await uploadAssetToDrive(token, resolvedAssetsFolderId, blob, fileName);

      replacements.set(mediaNode.id, {
        driveFileId: uploaded.fileId,
        driveViewLink: uploaded.webViewLink,
      });

      // Cache under the new Drive file ID AND all original local keys to guarantee permanent availability
      await storeImage(uploaded.fileId, blob, undefined, true);
      for (const key of candidateKeys) {
        await storeImage(key, blob, undefined, true);
      }

      synced++;
      if (onProgress) {
        onProgress(synced, pendingNodes.length);
      }
    } catch (uploadErr) {
      failed++;
      const message = getDriveSyncFailureMessage(uploadErr);
      console.warn(`[Drive Sync] Failed to sync node ${mediaNode.id} to Drive:`, uploadErr);
      replacements.set(mediaNode.id, {
        status: 'error',
        errorMessage: message,
      });
    }
  }

  if (replacements.size === 0) {
    return { updatedNodes: nodes, syncedCount: 0, failedCount: failed, resolvedAssetsFolderId };
  }

  const updatedNodes = nodes.map(n => {
    if ((n.type === 'image' || n.type === 'video') && replacements.has(n.id)) {
      const rep = replacements.get(n.id)!;
      if (rep.status === 'error') {
        return {
          ...n,
          status: 'error',
          errorMessage: rep.errorMessage || n.errorMessage,
          updatedAt: Date.now(),
        } as CanvasNode;
      }
      return {
        ...n,
        content: rep.driveFileId,
        driveFileId: rep.driveFileId,
        driveViewLink: rep.driveViewLink,
        status: 'idle',
        errorMessage: undefined,
        updatedAt: Date.now(),
      } as CanvasNode;
    }
    return n;
  });

  return { updatedNodes, syncedCount: synced, failedCount: failed, resolvedAssetsFolderId };
}

/**
 * Move image asset file to Google Drive Trash (Soft Delete) instead of permanent destruction.
 * Preserves local IndexedDB cache so that files can be restored without data loss.
 */
export async function deleteAssetFromDrive(token: string, fileId: string): Promise<void> {
  // Propagate failures so callers never report a successful discard or clear the cache after a failed trash request.
  await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, token, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });

  // NOTE: We intentionally DO NOT delete from IndexedDB cache.
  // Keeping the local blob guarantees that if the user undoes or restores from Drive trash,
  // the image will never be permanently lost.
}

/**
 * Rename project folder & spreadsheet
 */
export async function renameProject(
  token: string,
  folderId: string,
  newName: string,
  spreadsheetId?: string
): Promise<void> {
  await driveFetch(`https://www.googleapis.com/drive/v3/files/${folderId}`, token, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: newName }),
  });

  if (spreadsheetId) {
    await driveFetch(`https://www.googleapis.com/drive/v3/files/${spreadsheetId}`, token, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName }),
    });
  }
}

/**
 * Delete / trash project folder
 */
export async function deleteProject(token: string, folderId: string): Promise<void> {
  await driveFetch(`https://www.googleapis.com/drive/v3/files/${folderId}`, token, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
}

/**
 * Lightweight Drive metadata check to detect when another device updated the project Sheet.
 */
export async function getFileModifiedTime(token: string, fileId: string): Promise<string | null> {
  try {
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=modifiedTime`,
      token
    );
    const data = await res.json();
    return typeof data?.modifiedTime === 'string' ? data.modifiedTime : null;
  } catch {
    return null;
  }
}

export interface DriveAssetRecord {
  id: string;
  name: string;
  mimeType: string;
  webViewLink?: string;
  thumbnailLink?: string;
  createdTime?: string;
  size?: number;
}

/**
 * List all image files residing in the project folder and assets folder in Google Drive.
 */
export async function listAllDriveProjectAssets(
  token: string,
  projectFolderId?: string,
  assetsFolderId?: string
): Promise<DriveAssetRecord[]> {
  const assetRecords: DriveAssetRecord[] = [];
  const seenIds = new Set<string>();

  const folderIdsToScan: string[] = [];
  if (assetsFolderId) folderIdsToScan.push(assetsFolderId);
  if (projectFolderId && !assetsFolderId) {
    try {
      const resolved = await ensureAssetsFolder(token, projectFolderId);
      if (resolved) folderIdsToScan.push(resolved);
    } catch {}
    folderIdsToScan.push(projectFolderId);
  } else if (projectFolderId && !folderIdsToScan.includes(projectFolderId)) {
    folderIdsToScan.push(projectFolderId);
  }

  for (const fId of folderIdsToScan) {
    try {
      const query = `'${fId}' in parents and mimeType contains 'image/' and trashed = false`;
      const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
        query
      )}&fields=files(id, name, mimeType, webViewLink, thumbnailLink, createdTime, size)&pageSize=100`;

      const res = await driveFetch(url, token);
      const data = await res.json();
      const files: any[] = data.files || [];

      for (const f of files) {
        if (!seenIds.has(f.id)) {
          seenIds.add(f.id);
          assetRecords.push({
            id: f.id,
            name: f.name || `image_${f.id.slice(0, 6)}`,
            mimeType: f.mimeType || 'image/png',
            webViewLink: f.webViewLink,
            thumbnailLink: f.thumbnailLink,
            createdTime: f.createdTime,
            size: f.size ? parseInt(f.size, 10) : undefined,
          });
        }
      }
    } catch (e) {
      console.warn(`Error scanning folder ${fId} for assets:`, e);
    }
  }
  return assetRecords;
}

/**
 * Given an array of Google Drive file IDs, returns a Set of the IDs that still actually exist (are not 404/trashed).
 * This batches queries to avoid rate limits.
 */
export async function verifyDriveFileIds(token: string, fileIds: string[]): Promise<Set<string>> {
  const aliveIds = new Set<string>();
  const uniqueIds = Array.from(new Set(fileIds.filter(id => isDriveFileId(id))));
  
  if (uniqueIds.length === 0) return aliveIds;

  // If there's an error verifying, we MUST assume they are alive to prevent destructive false positives.
  const failedToVerifyIds = new Set<string>();

  // Batch query in chunks of 50 to stay within URL length limits
  const chunkSize = 50;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const queryParts = chunk.map(id => `id='${id}'`);
    const query = `(${queryParts.join(' or ')}) and trashed=false`;
    
    try {
      const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id)&pageSize=100`;
      const res = await driveFetch(url, token);
      const data = await res.json();
      
      if (data.files) {
        data.files.forEach((f: any) => aliveIds.add(f.id));
      }
    } catch (e) {
      console.warn('Error during batch verifyDriveFileIds, assuming files are alive to prevent destruction:', e);
      chunk.forEach(id => failedToVerifyIds.add(id));
    }
  }

  // For any files we couldn't verify due to API error, treat them as alive to be safe.
  failedToVerifyIds.forEach(id => aliveIds.add(id));
  
  return aliveIds;
}

/**
 * Non-destructive auto-healing for image nodes that lost their Drive links.
 * Matches nodes by originalFileName against existing Google Drive files.
 */
export async function healProjectImageNodes(
  token: string, projectFolderId?: string, spreadsheetId?: string, assetsFolderId?: string, nodes: CanvasNode[] = []
): Promise<{ healedNodes: CanvasNode[]; healedCount: number }> {
  const result = await healProjectMediaNodes(token, projectFolderId, spreadsheetId, assetsFolderId, expandImageVariantNodes(nodes));
  return { ...result, healedNodes: restoreImageVariantNodes(nodes, result.healedNodes) };
}

async function healProjectMediaNodes(
  token: string,
  projectFolderId?: string,
  spreadsheetId?: string,
  assetsFolderId?: string,
  nodes: CanvasNode[] = []
): Promise<{ healedNodes: CanvasNode[]; healedCount: number }> {
  const unlinkedImageNodes = nodes.filter(n => {
    if (n.type !== 'image' && n.type !== 'video') return false;
    const media = n as ImageNode | VideoNode;
    return !media.driveFileId || !isDriveFileId(media.driveFileId) || media.driveFileId === media.id;
  });

  if (unlinkedImageNodes.length === 0) {
    return { healedNodes: nodes, healedCount: 0 };
  }

  try {
    let resolvedFolderId = projectFolderId;
    if (!resolvedFolderId && spreadsheetId) {
      resolvedFolderId = (await getFileParentFolderId(token, spreadsheetId)) || undefined;
    }

    const driveRecords = await listAllDriveProjectAssets(
      token,
      resolvedFolderId,
      assetsFolderId
    );

    // CRITICAL: Strictly restrict healing to the project's own assets folder and project folder.
    // NEVER query the user's entire Google Drive globally, as generic file names (e.g. image.png)
    // from other unrelated folders (like Google AI Studio or personal files) would be erroneously matched!
    const allDriveImages = driveRecords;

    const GENERIC_FILE_NAMES = new Set(['image.png', 'image.jpg', 'image.jpeg', 'screenshot.png', 'blob', 'unnamed.png', 'untitled.png']);

    const byExactName = new Map<string, { id: string; webViewLink?: string }>();
    const byNormName = new Map<string, { id: string; webViewLink?: string }>();
    const byShortId = new Map<string, { id: string; webViewLink?: string }>();

    allDriveImages.forEach(f => {
      const lowerName = f.name.toLowerCase();
      if (!GENERIC_FILE_NAMES.has(lowerName)) {
        byExactName.set(f.name, f);
        const norm = f.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        byNormName.set(norm, f);
      }

      byShortId.set(f.id.slice(0, 8), f);
      const m = f.name.match(/Drive快取檔案 \(([a-zA-Z0-9_-]+)\.\.\.\)/);
      if (m) {
        byShortId.set(m[1].slice(0, 8), f);
      }
    });

    let healedCount = 0;
    const healedNodes = nodes.map(n => {
      if (n.type !== 'image' && n.type !== 'video') return n;
      const img = n as ImageNode | VideoNode;
      const isUnlinked = !img.driveFileId || !isDriveFileId(img.driveFileId) || img.driveFileId === img.id;
      if (!isUnlinked) return n;

      const fn = img.originalFileName || '';
      const normFn = fn.toLowerCase().replace(/[^a-z0-9]/g, '');

      let matched: { id: string; webViewLink?: string } | undefined = undefined;

      // Only match by name if the filename is not generic
      if (!GENERIC_FILE_NAMES.has(fn.toLowerCase())) {
        matched = byExactName.get(fn) || byNormName.get(normFn);
      }

      if (!matched && fn.includes('Drive快取檔案')) {
        const m = fn.match(/\(([a-zA-Z0-9_-]+)\.\.\.\)/);
        if (m) {
          matched = byShortId.get(m[1].slice(0, 8));
        }
      }

      if (matched) {
        healedCount++;
        return {
          ...img,
          content: matched.id,
          driveFileId: matched.id,
          driveViewLink: matched.webViewLink || `https://drive.google.com/file/d/${matched.id}/view`,
          status: 'idle',
          updatedAt: Date.now(),
        } as ImageNode;
      }

      return n;
    });

    return { healedNodes, healedCount };
  } catch (err) {
    console.warn('Error during healProjectImageNodes:', err);
    return { healedNodes: nodes, healedCount: 0 };
  }
}

