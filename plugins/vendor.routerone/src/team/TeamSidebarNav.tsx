import React, { useCallback, useEffect, useRef, useState } from 'react';

import type { ProviderSurfaceContext } from '../../../../shared/provider-kit/types';

import { shareActiveConversationToTeam } from './shareFlow';
import { teamApi, type TeamConversation, type TeamMentionNotice } from './teamApi';

const KV_TEAM_CACHE = 'ro_team_cache_v1';
const TEAM_TTL_MS = 45_000;

interface TeamCacheByWs {
  at?: number;
  conversations?: TeamConversation[];
  mentions?: TeamMentionNotice[];
  directory?: unknown[];
}

type TeamCacheMap = Record<string, TeamCacheByWs>;

interface TeamCacheMapEnvelope {
  userId: string;
  byWorkspace: TeamCacheMap;
}

function readTeamCacheForUser(raw: unknown, userId: string): TeamCacheMap {
  if (!userId || !raw || typeof raw !== 'object') return {};
  const env = raw as Partial<TeamCacheMapEnvelope>;
  if (env.userId !== userId || !env.byWorkspace || typeof env.byWorkspace !== 'object') {
    return {};
  }
  return env.byWorkspace;
}

export const TeamSidebarNav: React.FC<{ ctx: ProviderSurfaceContext }> = ({ ctx }) => {
  const { client, locale, signedIn, user, activeWorkspace } = ctx;
  const zh = locale.toLowerCase().startsWith('zh');

  // 安全加固：账号确认前不从快照直接渲染团队会话与 @ 提醒缓存
  const [convs, setConvs] = useState<TeamConversation[]>([]);
  const [mentions, setMentions] = useState<TeamMentionNotice[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const lastFetchedRef = useRef<Record<string, number>>({});

  const isOrg = activeWorkspace?.kind === 'organization';
  const unreadCount = mentions.filter((m) => !m.readAt).length;

  const refresh = useCallback(
    async (opts?: { force?: boolean }) => {
      const currentUserId = user?.id || '';
      if (!signedIn || !currentUserId || !activeWorkspace || !isOrg) {
        setConvs([]);
        setMentions([]);
        return;
      }
      const wsId = activeWorkspace.id;
      const now = Date.now();
      let cacheMap: TeamCacheMap = {};

      if (!opts?.force) {
        const kv = await client.kv
          .get<TeamCacheMapEnvelope>(KV_TEAM_CACHE)
          .catch(() => ({ found: false, value: undefined }));
        if (kv.found) {
          cacheMap = readTeamCacheForUser(kv.value, currentUserId);
          const hit = cacheMap[wsId];
          if (hit) {
            if (Array.isArray(hit.conversations)) setConvs(hit.conversations.slice(0, 6));
            if (Array.isArray(hit.mentions)) setMentions(hit.mentions);
            if (typeof hit.at === 'number' && now - hit.at < TEAM_TTL_MS) {
              lastFetchedRef.current[wsId] = hit.at;
              return;
            }
          }
        }
        const memAt = lastFetchedRef.current[wsId] ?? 0;
        if (memAt > 0 && now - memAt < TEAM_TTL_MS) return;
      }

      const [list, notices] = await Promise.all([
        teamApi.listConversations(client, wsId).catch(() => null),
        teamApi.listMentions(client, wsId).catch(() => null),
      ]);
      const nextConvs = list ?? convs;
      const nextMentions = notices ?? mentions;
      if (list) setConvs(list.slice(0, 6));
      if (notices) setMentions(notices);
      const fetchedAt = Date.now();
      lastFetchedRef.current[wsId] = fetchedAt;
      if (list || notices) {
        const nextMap: TeamCacheMap = {
          ...cacheMap,
          [wsId]: {
            ...cacheMap[wsId],
            at: fetchedAt,
            conversations: nextConvs,
            mentions: nextMentions,
          },
        };
        void client.kv
          .set(KV_TEAM_CACHE, { userId: currentUserId, byWorkspace: nextMap } satisfies TeamCacheMapEnvelope)
          .catch(() => undefined);
      }
      const unread = nextMentions.filter((m) => !m.readAt).length;
      void client.ui
        .setChromeState({
          id: 'team-sessions-nav',
          badge: unread > 0 ? unread : null,
          tone: unread > 0 ? 'accent' : 'neutral',
        })
        .catch(() => undefined);
    },
    [activeWorkspace, client, convs, isOrg, mentions, signedIn, user?.id],
  );

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkspace?.id, isOrg, signedIn, user?.id]);

  if (!signedIn) {
    return (
      <div className="np-sunken" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ fontSize: 12, color: 'var(--cd-color-text-muted)' }}>
          {zh ? '连接 RouterOne 后查看团队会话与 @ 提醒。' : 'Connect RouterOne to view team sessions.'}
        </div>
        <button
          className="np-btn np-btn-primary np-btn-sm"
          onClick={() => void client.ui.openSurface({ id: 'welcome-signin', mode: 'modal' })}
        >
          {zh ? '连接账号' : 'Connect'}
        </button>
      </div>
    );
  }

  if (!isOrg || !activeWorkspace) {
    return (
      <div className="np-sunken" style={{ fontSize: 12, color: 'var(--cd-color-text-muted)' }}>
        {zh ? '切换到组织工作区即可使用团队会话。' : 'Switch to an organization workspace for team sessions.'}
      </div>
    );
  }

  const handleShareCurrent = async () => {
    setBusy(true);
    setMsg('');
    try {
      const res = await shareActiveConversationToTeam(client, activeWorkspace.id, undefined, {
        accountId: user?.id || 'unknown',
        workspaceName: activeWorkspace.name,
      });
      if (res.cancelled) return;
      setMsg(
        res.alreadySynced
          ? zh ? '已全部同步' : 'Already synced'
          : zh ? `已同步 ${res.postedCount} 条` : `Synced ${res.postedCount}`,
      );
      await refresh({ force: true });
      if (res.conversation?.id) {
        void client.ui.openSurface({
          id: 'team-timeline',
          mode: 'side-tab',
          context: { workspaceId: activeWorkspace.id, conversationId: res.conversation.id },
        });
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <button
          className="np-btn np-btn-primary np-btn-xs"
          style={{ flex: 1 }}
          disabled={busy}
          onClick={() => void handleShareCurrent()}
        >
          {zh ? '分享当前对话' : 'Share Chat'}
        </button>
        <button
          className="np-btn np-btn-xs"
          onClick={() => void client.ui.openSurface({ id: 'team-hub', mode: 'page' })}
        >
          {unreadCount > 0 ? `@${unreadCount}` : zh ? '全部' : 'All'}
        </button>
      </div>
      {msg && <div style={{ fontSize: 11, color: 'var(--cd-color-accent-strong)', padding: '0 2px' }}>{msg}</div>}
      {convs.length === 0 ? (
        <div style={{ fontSize: 11, color: 'var(--cd-color-text-subtle)', padding: '4px 6px' }}>
          {zh ? '暂无团队会话' : 'No team sessions yet'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {convs.map((c) => (
            <button
              key={c.id}
              className="np-nav-item"
              onClick={() =>
                void client.ui.openSurface({
                  id: 'team-timeline',
                  mode: 'side-tab',
                  context: { workspaceId: activeWorkspace.id, conversationId: c.id },
                })
              }
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {c.title || (zh ? '未命名团队会话' : 'Untitled session')}
              </span>
              <span className="np-badge" style={{ height: 18, padding: '0 6px', fontSize: 10 }}>
                {c.eventCount}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
