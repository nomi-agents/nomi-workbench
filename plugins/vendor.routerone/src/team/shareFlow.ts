import type { NomiPluginClient, PluginExportedTurn } from '../../../../shared/plugin-client/client';

import { teamApi, type TeamConversation } from './teamApi';

const TEAM_BODY_MAX = 20_000;
const TEAM_REPORT_MAX = 200_000;
const TARGET_SYNC_KV_PREFIX = 'team_target_sync_v2:';
const LAST_TARGET_KV_PREFIX = 'team_last_target_v2:';

interface TargetSyncRecord {
  byLocalSession: Record<string, string[]>;
  updatedAt: number;
}

export interface ShareConversationOptions {
  accountId: string;
  workspaceName?: string;
  targetTitle?: string;
  /** 默认为 false：绝不自动附发完整 Markdown 报告，仅在用户显式请求且单独确认后生成 */
  includeReport?: boolean;
}

function splitChunks(text: string, maxLen: number): string[] {
  if (text.length <= maxLen) return [text];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += maxLen) {
    out.push(text.slice(i, i + maxLen));
  }
  return out;
}

function formatTurnsMarkdown(title: string, turns: PluginExportedTurn[]): string {
  const lines: string[] = [`# ${title || 'Shared Conversation'}`, ''];
  for (const turn of turns) {
    lines.push(`## ${turn.role === 'user' ? 'User' : 'AI (Nomi)'}`);
    lines.push('');
    lines.push(turn.content);
    lines.push('');
  }
  const md = lines.join('\n');
  return md.length > TEAM_REPORT_MAX ? `${md.slice(0, TEAM_REPORT_MAX - 1)}…` : md;
}

function targetSyncKey(accountId: string, workspaceId: string, teamConvId: string): string {
  return `${TARGET_SYNC_KV_PREFIX}${accountId}:${workspaceId}:${teamConvId}`;
}

export async function shareActiveConversationToTeam(
  client: NomiPluginClient,
  workspaceId: string,
  targetConversationId?: string,
  opts?: ShareConversationOptions,
): Promise<{
  cancelled?: boolean;
  alreadySynced?: boolean;
  conversation: TeamConversation | null;
  postedCount: number;
  reportPublished?: boolean;
}> {
  const accountId = opts?.accountId?.trim() || 'unknown';
  let prevTargetRecord: TargetSyncRecord | undefined;
  let excludeBySession: Record<string, string[]> | undefined;

  if (targetConversationId) {
    const syncRes = await client.kv
      .get<TargetSyncRecord>(targetSyncKey(accountId, workspaceId, targetConversationId))
      .catch(() => ({ found: false, value: undefined }));
    if (syncRes.found && syncRes.value && typeof syncRes.value === 'object') {
      prevTargetRecord = syncRes.value;
      excludeBySession = syncRes.value.byLocalSession;
    }
  }

  const exported = await client.conversations.exportTurns({
    ...(excludeBySession ? { excludeBySession } : {}),
    scope: {
      accountId,
      workspaceId,
      ...(opts?.workspaceName ? { workspaceName: opts.workspaceName } : {}),
      ...(targetConversationId ? { targetConversationId } : {}),
      ...(opts?.targetTitle ? { targetTitle: opts.targetTitle } : {}),
    },
  });
  if (exported.cancelled || !exported.sessionId) {
    return { cancelled: true, conversation: null, postedCount: 0 };
  }

  let teamConvId = targetConversationId || '';
  if (!teamConvId) {
    const lastRes = await client.kv
      .get<string>(`${LAST_TARGET_KV_PREFIX}${accountId}:${workspaceId}:${exported.sessionId}`)
      .catch(() => ({ found: false, value: undefined }));
    if (lastRes.found && typeof lastRes.value === 'string' && lastRes.value.trim()) {
      teamConvId = lastRes.value.trim();
    }
  }

  let conv: TeamConversation | null = null;
  if (!teamConvId) {
    const title = (exported.title || 'Shared Nomi Conversation').slice(0, 80);
    conv = await teamApi.createConversation(client, workspaceId, {
      title,
      billingAttribution: 'personal_key',
    });
    teamConvId = conv.id;
  }

  // 按目标团队会话严格隔离同步记录，避免切换目标会话时漏同步或跨会话串账
  if (!prevTargetRecord) {
    const syncRes = await client.kv
      .get<TargetSyncRecord>(targetSyncKey(accountId, workspaceId, teamConvId))
      .catch(() => ({ found: false, value: undefined }));
    if (syncRes.found && syncRes.value && typeof syncRes.value === 'object') {
      prevTargetRecord = syncRes.value;
    }
  }
  const byLocalSession: Record<string, string[]> = { ...(prevTargetRecord?.byLocalSession ?? {}) };
  const syncedSet = new Set(byLocalSession[exported.sessionId] ?? []);

  const pendingTurns = exported.turns.filter(
    (turn) => !syncedSet.has(turn.id) && turn.content.trim().length > 0,
  );
  if (pendingTurns.length === 0) {
    return { alreadySynced: true, conversation: conv, postedCount: 0 };
  }

  let postedCount = 0;
  for (const turn of pendingTurns) {
    const kind = turn.role === 'user' ? 'message' : 'agent_run_summary';
    const raw =
      turn.role === 'assistant'
        ? `[AI · ${turn.responseModel || turn.model || 'Nomi'}]\n${turn.content}`
        : turn.content;
    const chunks = splitChunks(raw, TEAM_BODY_MAX);
    for (let i = 0; i < chunks.length; i += 1) {
      await teamApi.postEvent(client, teamConvId, {
        kind,
        body: chunks[i],
        clientEventId: `${turn.id}:${i}`,
      });
      postedCount += 1;
    }
    syncedSet.add(turn.id);
  }

  // 默认绝不自动附发完整 Markdown 报告；仅在显式请求并由用户单独确认后，用本次选中消息生成
  let reportPublished = false;
  if (opts?.includeReport) {
    const okReport = await client.ui.confirm(
      `是否将本次已选中的 ${pendingTurns.length} 条消息额外生成为 Markdown 报告并发布到团队会话「${opts.targetTitle || conv?.title || teamConvId}」？`,
      { title: '确认发布 Markdown 报告' },
    );
    if (okReport) {
      await teamApi.publishReport(
        client,
        teamConvId,
        `${exported.title || 'Conversation'} (Selected Report)`.slice(0, 120),
        formatTurnsMarkdown(exported.title, pendingTurns),
      );
      reportPublished = true;
    }
  }

  byLocalSession[exported.sessionId] = [...syncedSet];
  await client.kv
    .set(targetSyncKey(accountId, workspaceId, teamConvId), {
      byLocalSession,
      updatedAt: Date.now(),
    } satisfies TargetSyncRecord)
    .catch(() => undefined);
  await client.kv
    .set(`${LAST_TARGET_KV_PREFIX}${accountId}:${workspaceId}:${exported.sessionId}`, teamConvId)
    .catch(() => undefined);

  if (!conv) {
    conv = await teamApi.getConversation(client, teamConvId).catch(() => null);
  }
  return { conversation: conv, postedCount, reportPublished };
}
