import type { NomiPluginClient } from '../../../../shared/plugin-client/client';
import { getRouterOneEnv } from '../envConfig';

export const TEAM_ARTIFACT_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const ALLOWED_ARTIFACT_CONTENT_TYPES = new Set([
  'application/pdf',
  'application/zip',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

export type TeamBillingAttribution = 'personal_key' | 'team_budget';

export interface TeamConversation {
  id: string;
  workspaceId: string;
  organizationAccountId?: string;
  title: string;
  createdByUserId: string;
  continuationUserIds: string[];
  billingAttribution: TeamBillingAttribution;
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
  lastEventSeq?: string;
  lastEventAt?: string;
  eventCount: number;
}

export interface TeamMention {
  userId: string;
  label: string;
  start?: number;
  end?: number;
}

export interface TeamEvent {
  id: string;
  seq: string;
  conversationId: string;
  kind: 'message' | 'system' | 'agent_run_summary' | 'approval' | 'mention' | 'artifact_published' | string;
  authorUserId?: string;
  authorName?: string;
  body: string;
  mentions?: TeamMention[];
  artifactId?: string;
  outcome?: string;
  createdAt: string;
}

export interface TeamDirectoryEntry {
  userId: string;
  label: string;
  name?: string;
  alias?: string;
  email?: string;
  role?: string;
}

export interface TeamMentionNotice {
  id: string;
  conversationId: string;
  conversationTitle?: string;
  eventId: string;
  excerpt?: string;
  authorUserId?: string;
  createdAt: string;
  readAt?: string;
}

export interface TeamArtifact {
  id: string;
  conversationId: string;
  kind: 'report' | 'file' | string;
  title: string;
  text?: string;
  hasFile?: boolean;
  storageKey?: string;
  createdByUserId: string;
  createdAt: string;
}

function enc(s: string): string {
  return encodeURIComponent(s);
}

async function roGet<T>(client: NomiPluginClient, path: string): Promise<T> {
  const env = await getRouterOneEnv(client);
  const res = await client.net.request<T>({
    method: 'GET',
    url: `${env.apiBase}${path}`,
    authSlot: env.authSlot,
  });
  if (!res.ok) throw new Error(`RouterOne HTTP ${res.status}`);
  return res.data;
}

async function roSend<T>(
  client: NomiPluginClient,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  const env = await getRouterOneEnv(client);
  const res = await client.net.request<T>({
    method,
    url: `${env.apiBase}${path}`,
    authSlot: env.authSlot,
    ...(body !== undefined ? { body } : {}),
  });
  if (!res.ok) throw new Error(`RouterOne HTTP ${res.status}`);
  return res.data;
}

export function billingOf(conv: TeamConversation | null | undefined): TeamBillingAttribution {
  return conv?.billingAttribution === 'team_budget' ? 'team_budget' : 'personal_key';
}

export function canContinueTeamSession(conv: TeamConversation | null | undefined, userId: string): boolean {
  if (!userId || !conv || conv.archivedAt) return false;
  return conv.createdByUserId === userId || (conv.continuationUserIds ?? []).includes(userId);
}

export const teamApi = {
  listConversations: async (client: NomiPluginClient, workspaceId: string): Promise<TeamConversation[]> => {
    const rows = await roGet<TeamConversation[]>(client, `/workspaces/${enc(workspaceId)}/team-conversations`);
    return Array.isArray(rows) ? rows.map((r) => ({ ...r, title: r.title ?? '' })) : [];
  },

  createConversation: async (
    client: NomiPluginClient,
    workspaceId: string,
    input: { title?: string; billingAttribution?: TeamBillingAttribution },
  ): Promise<TeamConversation> => {
    const body: Record<string, unknown> = {};
    if (input.title?.trim()) body.title = input.title.trim();
    if (input.billingAttribution) body.billingAttribution = input.billingAttribution;
    return await roSend<TeamConversation>(
      client,
      'POST',
      `/workspaces/${enc(workspaceId)}/team-conversations`,
      body,
    );
  },

  getConversation: (client: NomiPluginClient, convId: string) =>
    roGet<TeamConversation>(client, `/team-conversations/${enc(convId)}`),

  setBillingAttribution: (
    client: NomiPluginClient,
    convId: string,
    billingAttribution: TeamBillingAttribution,
  ) =>
    roSend<TeamConversation>(client, 'PATCH', `/team-conversations/${enc(convId)}`, {
      billingAttribution,
    }),

  listEvents: async (client: NomiPluginClient, convId: string, after?: string): Promise<TeamEvent[]> => {
    const qs = after ? `?after=${enc(after)}` : '';
    const rows = await roGet<TeamEvent[]>(client, `/team-conversations/${enc(convId)}/events${qs}`);
    return Array.isArray(rows) ? rows : [];
  },

  postEvent: (
    client: NomiPluginClient,
    convId: string,
    input: {
      kind: 'message' | 'agent_run_summary' | 'approval' | 'mention';
      body: string;
      clientEventId?: string;
      mentions?: Array<{ userId: string; start?: number; end?: number }>;
    },
  ) => roSend<TeamEvent>(client, 'POST', `/team-conversations/${enc(convId)}/events`, input),

  listDirectory: async (client: NomiPluginClient, workspaceId: string): Promise<TeamDirectoryEntry[]> => {
    const rows = await roGet<TeamDirectoryEntry[]>(client, `/workspaces/${enc(workspaceId)}/team-directory`);
    return Array.isArray(rows) ? rows : [];
  },

  listMentions: async (client: NomiPluginClient, workspaceId: string): Promise<TeamMentionNotice[]> => {
    const rows = await roGet<TeamMentionNotice[]>(client, `/workspaces/${enc(workspaceId)}/team-mentions`);
    return Array.isArray(rows) ? rows : [];
  },

  markMentionRead: (client: NomiPluginClient, workspaceId: string, noticeId: string) =>
    roSend<unknown>(client, 'POST', `/workspaces/${enc(workspaceId)}/team-mentions/${enc(noticeId)}/read`, {}),

  listArtifacts: async (client: NomiPluginClient, convId: string): Promise<TeamArtifact[]> => {
    const rows = await roGet<TeamArtifact[]>(client, `/team-conversations/${enc(convId)}/artifacts`);
    return Array.isArray(rows) ? rows : [];
  },

  publishReport: (client: NomiPluginClient, convId: string, title: string, text: string) =>
    roSend<TeamArtifact>(client, 'POST', `/team-conversations/${enc(convId)}/artifacts`, {
      kind: 'report',
      title,
      text,
    }),

  uploadAndPublishFile: async (
    client: NomiPluginClient,
    convId: string,
    input: { title: string; filename: string; contentType: string; bytes: Uint8Array },
  ): Promise<TeamArtifact> => {
    if (!ALLOWED_ARTIFACT_CONTENT_TYPES.has(input.contentType)) {
      throw new Error(`Unsupported file type: ${input.contentType}`);
    }
    if (input.bytes.byteLength <= 0 || input.bytes.byteLength > TEAM_ARTIFACT_FILE_MAX_BYTES) {
      throw new Error('File size must be between 1 byte and 25 MiB');
    }
    const env = await getRouterOneEnv(client);
    const presignRes = await client.net.request<{
      uploadUrl: string;
      key: string;
      headers?: Record<string, string>;
    }>({
      method: 'POST',
      url: `${env.apiBase}/uploads/presign`,
      authSlot: env.authSlot,
      body: {
        target: 'team-artifact-file',
        ownerId: convId,
        contentType: input.contentType,
        contentLength: input.bytes.byteLength,
        filename: input.filename,
      },
      capturePresignedUrl: { jsonPath: 'uploadUrl' },
    });
    if (!presignRes.ok) {
      throw new Error(`RouterOne HTTP ${presignRes.status}`);
    }
    const presign = presignRes.data;
    if (!presign.uploadUrl || !presign.key) {
      throw new Error('RouterOne did not return an upload URL');
    }
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < input.bytes.length; i += chunk) {
      binary += String.fromCharCode(...input.bytes.subarray(i, i + chunk));
    }
    const contentBase64 = btoa(binary);
    const putRes = await client.net.uploadPresigned({
      uploadUrl: presign.uploadUrl,
      contentType: input.contentType,
      contentBase64,
      ...(presign.headers ? { headers: presign.headers } : {}),
    });
    if (!putRes.ok) {
      throw new Error(`Presigned upload failed (HTTP ${putRes.status})`);
    }
    return await roSend<TeamArtifact>(client, 'POST', `/team-conversations/${enc(convId)}/artifacts`, {
      kind: 'file',
      title: input.title,
      storageKey: presign.key,
    });
  },

  getArtifactDownloadUrl: (client: NomiPluginClient, convId: string, artifactId: string) =>
    roGet<{ artifactId: string; downloadUrl: string; expiresIn: number }>(
      client,
      `/team-conversations/${enc(convId)}/artifacts/${enc(artifactId)}/download`,
    ),
};
