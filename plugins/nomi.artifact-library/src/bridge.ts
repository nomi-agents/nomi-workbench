import { defineStudioPlugin, type NomiPluginClient } from '@nomi-ai/plugin-sdk/client';

export interface VaultDocEntry {
  id: string;
  studioType: string;
  title: string;
  projectId?: string;
  sessionId?: string;
  itemCount: number;
  changedCount: number;
  openComments: number;
  headRevision: number;
  contentVersion?: number;
  updatedAt: number;
}

export interface VaultDocView {
  document: {
    id: string;
    studioType: string;
    title: string;
    projectId?: string;
    headRevision: number;
    contentVersion?: number;
    items?: Record<string, { id: string; title: string; changed?: boolean; contentType?: string }>;
  };
  payloads?: Record<string, string>;
}

export interface VaultRevision {
  revision: number;
  contentVersion?: number;
  author: string;
  summary: string;
  createdAt: number;
}

export interface VaultImageItem {
  file: string;
  source: string;
  createdAt: number;
  bytes: number;
  model?: string;
  prompt?: string;
  aspect?: string;
  conversationId?: string;
  projectId?: string;
  category: string;
  tags: string[];
  width?: number;
  height?: number;
}

export interface HostContext {
  sessionId?: string;
  projectId?: string;
}

export interface VaultBridge {
  readonly isDemo: boolean;
  readonly canWrite: boolean;
  readonly hostConfirmsDelete: boolean;
  readonly locale: string;
  readonly initialContext: HostContext;
  listDocs: (filter?: { projectId?: string; studioType?: string }) => Promise<VaultDocEntry[]>;
  getDoc: (docId: string, opts?: { version?: number; includePayloads?: boolean }) => Promise<VaultDocView>;
  listRevisions: (docId: string) => Promise<VaultRevision[]>;
  deleteDoc: (docId: string) => Promise<boolean>;
  acceptRevision: (docId: string) => Promise<void>;
  listImages: () => Promise<VaultImageItem[]>;
  readImageDataUrl: (file: string) => Promise<string | null>;
  deleteImage: (file: string) => Promise<boolean>;
  updateImageCategory: (file: string, category: string) => Promise<void>;
  openTab: (input: { docId: string; studioType: string; title?: string }) => Promise<void>;
  openMarketplace: (kind?: string) => Promise<void>;
  attachRef: (input: { docId: string; version: number; title: string; intent: 'reference' | 'edit' | 'derive' }) => Promise<void>;
  attachImagePrompt: (text: string) => Promise<void>;
  confirm: (message: string, danger?: boolean) => Promise<boolean>;
  onDocsChanged: (fn: () => void) => () => void;
  onImagesChanged: (fn: () => void) => () => void;
  onLocaleChange: (fn: (locale: string) => void) => () => void;
  onContextChange: (fn: (ctx: HostContext) => void) => () => void;
  dispose: () => void;
}

function readContext(raw?: Record<string, unknown>): HostContext {
  if (!raw) return {};
  return {
    sessionId: typeof raw.sessionId === 'string' && raw.sessionId ? raw.sessionId : undefined,
    projectId: typeof raw.projectId === 'string' && raw.projectId ? raw.projectId : undefined,
  };
}

function createHostBridge(
  client: NomiPluginClient,
  canWrite: boolean,
  hostConfirmsDelete: boolean,
): VaultBridge {
  return {
    isDemo: false,
    canWrite,
    hostConfirmsDelete,
    locale: client.init.locale || 'zh-CN',
    initialContext: readContext(client.init.context),
    listDocs: async (filter) =>
      (await client.call<VaultDocEntry[]>('artifacts.listDocs', filter ?? {})) ?? [],
    getDoc: (docId, opts) =>
      client.call<VaultDocView>('artifacts.getDoc', {
        docId,
        includePayloads: opts?.includePayloads ?? true,
        ...(opts?.version !== undefined ? { version: opts.version } : {}),
      }),
    listRevisions: async (docId) =>
      (await client.call<VaultRevision[]>('artifacts.listRevisions', { docId })) ?? [],
    deleteDoc: async (docId) => {
      const res = await client.call<{ deleted?: boolean; cancelled?: boolean }>(
        'artifacts.deleteDoc',
        { docId },
      );
      return Boolean(res?.deleted && !res?.cancelled);
    },
    acceptRevision: async (docId) => {
      await client.call('artifacts.acceptRevision', { docId });
    },
    listImages: async () =>
      (await client.call<VaultImageItem[]>('artifacts.listImages')) ?? [],
    readImageDataUrl: async (file) => {
      const res = await client.call<{ dataUrl?: string }>('artifacts.readImageDataUrl', { file });
      return typeof res?.dataUrl === 'string' ? res.dataUrl : null;
    },
    deleteImage: async (file) => {
      const res = await client.call<{ deleted?: boolean; cancelled?: boolean }>(
        'artifacts.deleteImage',
        { file },
      );
      return Boolean(res?.deleted && !res?.cancelled);
    },
    updateImageCategory: async (file, category) => {
      await client.call('artifacts.updateImageCategory', { file, category });
    },
    openTab: async (input) => {
      await client.call('ui.openTab', input);
    },
    openMarketplace: async (kind = 'workbench') => {
      await client.call('ui.openMarketplace', { kind });
    },
    attachRef: async (input) => {
      await client.call('artifacts.attachRef', input);
    },
    attachImagePrompt: async (text) => {
      await client.call('chat.attachContext', { title: 'Image reference', summary: text, target: 'main' });
    },
    confirm: (message, danger) => client.ui.confirm(message, { danger }),
    onDocsChanged: (fn) => client.on('studio.docChanged', () => fn()),
    onImagesChanged: (fn) => client.on('artifacts.imagesChanged', () => fn()),
    onLocaleChange: (fn) =>
      client.on<{ locale?: string }>('locale.changed', (p) => {
        if (typeof p?.locale === 'string') fn(p.locale);
      }),
    onContextChange: (fn) =>
      client.on<Record<string, unknown>>('context.changed', (p) => fn(readContext(p))),
    dispose: () => client.dispose(),
  };
}

function createDemoBridge(): VaultBridge {
  return {
    isDemo: true,
    canWrite: true,
    hostConfirmsDelete: true,
    locale: 'zh-CN',
    initialContext: {},
    listDocs: async () => [],
    getDoc: async (docId) => ({
      document: { id: docId, studioType: 'markdown', title: 'Demo', headRevision: 1, contentVersion: 1 },
      payloads: { body: '# Demo' },
    }),
    listRevisions: async () => [],
    deleteDoc: async () => true,
    acceptRevision: async () => undefined,
    listImages: async () => [],
    readImageDataUrl: async () => null,
    deleteImage: async () => true,
    updateImageCategory: async () => undefined,
    openTab: async () => undefined,
    openMarketplace: async () => undefined,
    attachRef: async () => undefined,
    attachImagePrompt: async () => undefined,
    confirm: async () => true,
    onDocsChanged: () => () => undefined,
    onImagesChanged: () => () => undefined,
    onLocaleChange: () => () => undefined,
    onContextChange: () => () => undefined,
    dispose: () => undefined,
  };
}

export async function connectVaultBridge(): Promise<VaultBridge> {
  try {
    const client = await defineStudioPlugin({}, { handshakeTimeoutMs: 1500 });
    let canWrite = false;
    try {
      const info = await client.getPluginInfo();
      canWrite = Boolean(info.permissions?.includes('bridge:artifacts.write'));
    } catch {
      canWrite = false;
    }
    let hostConfirmsDelete = false;
    try {
      await client.call('ui.openSurface', {});
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
      // Nomi >= 2.6.14 registers local handler ui.openSurface (throws BAD_INPUT on empty id)
      // and enforces host-side confirmToken dialogs on artifacts.deleteDoc / deleteImage.
      // Nomi <= 2.6.13 has no ui.openSurface (throws METHOD_NOT_FOUND) and deletes immediately.
      hostConfirmsDelete = code === 'BAD_INPUT';
    }
    return createHostBridge(client, canWrite, hostConfirmsDelete);
  } catch {
    return createDemoBridge();
  }
}
