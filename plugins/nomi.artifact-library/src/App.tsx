import React, { useCallback, useEffect, useMemo, useState } from 'react';

import type {
  HostContext,
  VaultBridge,
  VaultDocEntry,
  VaultDocView,
  VaultImageItem,
  VaultRevision,
} from './bridge';
import { diffLines } from './diff';
import { normalizeLocale, tr, type Locale, type LocaleKey } from './locales';

type KindFilter = 'all' | 'doc' | 'canvas' | 'slides' | 'web' | 'sheet' | 'image' | 'other';
type StatusFilter = 'all' | 'updated' | 'comments';

const CATEGORIES = ['illustration', 'people', 'landscape', 'animal', 'other'] as const;

function kindOf(studioType: string): KindFilter {
  const s = studioType.trim().toLowerCase();
  if (s.includes('canvas') || s.includes('board')) return 'canvas';
  if (s.includes('slide') || s.includes('ppt')) return 'slides';
  if (s.includes('doc') || s === 'markdown') return 'doc';
  if (s.includes('web') || s === 'html' || s === 'react') return 'web';
  if (s.includes('sheet') || s.includes('csv') || s === 'table') return 'sheet';
  return 'other';
}

function kindLabel(locale: Locale, kind: KindFilter): string {
  const map: Record<KindFilter, LocaleKey> = {
    all: 'kindAll',
    doc: 'kindDoc',
    canvas: 'kindCanvas',
    slides: 'kindSlides',
    web: 'kindWeb',
    sheet: 'kindSheet',
    image: 'kindImage',
    other: 'kindOther',
  };
  return tr(locale, map[kind]);
}

function catLabel(locale: Locale, cat: string): string {
  const map: Record<string, LocaleKey> = {
    all: 'catAll',
    illustration: 'catIllustration',
    people: 'catPeople',
    landscape: 'catLandscape',
    animal: 'catAnimal',
    other: 'catOther',
  };
  return tr(locale, map[cat] ?? 'catOther');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ImageThumb({
  file,
  bridge,
  cache,
}: {
  file: string;
  bridge: VaultBridge;
  cache: React.MutableRefObject<Map<string, string>>;
}) {
  const [src, setSrc] = useState<string | null>(() => cache.current.get(file) ?? null);
  useEffect(() => {
    if (src) return;
    let alive = true;
    void bridge
      .readImageDataUrl(file)
      .then((url) => {
        if (!alive || !url) return;
        cache.current.set(file, url);
        setSrc(url);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [file, bridge, cache, src]);
  if (!src) return <span className="vault-badge">IMG</span>;
  return <img src={src} alt="" loading="lazy" />;
}

export const App: React.FC<{ bridge: VaultBridge }> = ({ bridge }) => {
  const [locale, setLocale] = useState<Locale>(() => normalizeLocale(bridge.locale));
  const [context, setContext] = useState<HostContext>(() => bridge.initialContext);
  const [scope, setScope] = useState<'all' | 'project'>('all');
  const [kind, setKind] = useState<KindFilter>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [category, setCategory] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [docs, setDocs] = useState<VaultDocEntry[]>([]);
  const [images, setImages] = useState<VaultImageItem[]>([]);
  const [error, setError] = useState('');
  const [missingEditor, setMissingEditor] = useState(false);

  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [docView, setDocView] = useState<VaultDocView | null>(null);
  const [revisions, setRevisions] = useState<VaultRevision[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<number | undefined>(undefined);
  const [compareVersion, setCompareVersion] = useState<number | undefined>(undefined);
  const [priorBody, setPriorBody] = useState<string | null>(null);

  const [activeImage, setActiveImage] = useState<VaultImageItem | null>(null);
  const imgCacheRef = React.useRef(new Map<string, string>());

  const refreshAll = useCallback(async () => {
    try {
      const [nextDocs, nextImages] = await Promise.all([
        bridge.listDocs(scope === 'project' && context.projectId ? { projectId: context.projectId } : undefined),
        bridge.listImages(),
      ]);
      setDocs(nextDocs);
      setImages(nextImages);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : tr(locale, 'loadError'));
    }
  }, [bridge, scope, context.projectId, locale]);

  useEffect(() => {
    void refreshAll();
    const offDocs = bridge.onDocsChanged(() => void refreshAll());
    const offImgs = bridge.onImagesChanged(() => void refreshAll());
    const offLocale = bridge.onLocaleChange((next) => setLocale(normalizeLocale(next)));
    const offCtx = bridge.onContextChange((ctx) => setContext(ctx));
    return () => {
      offDocs();
      offImgs();
      offLocale();
      offCtx();
    };
  }, [bridge, refreshAll]);

  const loadDocPreview = useCallback(
    async (docId: string, version?: number, compare?: number) => {
      try {
        const [view, revs, prior] = await Promise.all([
          bridge.getDoc(docId, { version, includePayloads: true }),
          bridge.listRevisions(docId).catch(() => []),
          compare !== undefined
            ? bridge.getDoc(docId, { version: compare, includePayloads: true }).catch(() => null)
            : Promise.resolve(null),
        ]);
        setDocView(view);
        setRevisions(revs);
        setPriorBody(prior?.payloads?.body ?? null);
        setError('');
      } catch (e) {
        setError(e instanceof Error ? e.message : tr(locale, 'loadError'));
      }
    },
    [bridge, locale],
  );

  useEffect(() => {
    if (!selectedDocId) return;
    void loadDocPreview(selectedDocId, selectedVersion, compareVersion);
  }, [selectedDocId, selectedVersion, compareVersion, loadDocPreview]);

  const scopedImages = useMemo(() => {
    if (scope === 'project' && context.projectId) {
      return images.filter((img) => img.projectId === context.projectId);
    }
    return images;
  }, [images, scope, context.projectId]);

  const filteredDocs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return docs.filter((d) => {
      if (status === 'updated' && d.changedCount <= 0) return false;
      if (status === 'comments' && d.openComments <= 0) return false;
      if (kind !== 'all' && kindOf(d.studioType) !== kind) return false;
      if (!q) return true;
      return d.title.toLowerCase().includes(q) || d.studioType.toLowerCase().includes(q);
    });
  }, [docs, status, kind, query]);

  const filteredImages = useMemo(() => {
    if (status !== 'all' || (kind !== 'all' && kind !== 'image')) return [];
    const q = query.trim().toLowerCase();
    return scopedImages.filter((img) => {
      if (kind === 'image' && category !== 'all' && img.category !== category) return false;
      if (!q) return true;
      return [img.prompt ?? '', img.file, img.model ?? '', ...(img.tags ?? [])]
        .join('\n')
        .toLowerCase()
        .includes(q);
    });
  }, [scopedImages, status, kind, category, query]);

  const counts = useMemo(() => {
    const m: Record<KindFilter, number> = {
      all: docs.length + scopedImages.length,
      doc: 0,
      canvas: 0,
      slides: 0,
      web: 0,
      sheet: 0,
      image: scopedImages.length,
      other: 0,
    };
    for (const d of docs) m[kindOf(d.studioType)] += 1;
    return m;
  }, [docs, scopedImages]);

  const usedBytes = useMemo(() => scopedImages.reduce((acc, i) => acc + (i.bytes || 0), 0), [scopedImages]);

  const openDoc = async (doc: VaultDocEntry) => {
    setMissingEditor(false);
    if (doc.studioType === 'markdown') {
      setSelectedDocId(doc.id);
      setSelectedVersion(undefined);
      setCompareVersion(undefined);
      return;
    }
    try {
      await bridge.openTab({ docId: doc.id, studioType: doc.studioType, title: doc.title });
    } catch {
      setMissingEditor(true);
    }
  };

  const handleDeleteDoc = async (doc: VaultDocEntry) => {
    if (!bridge.canWrite) return;
    if (!bridge.hostConfirmsDelete) {
      const ok = await bridge.confirm(tr(locale, 'confirmDeleteDoc', doc.title), true);
      if (!ok) return;
    }
    const deleted = await bridge.deleteDoc(doc.id);
    if (!deleted) return;
    if (selectedDocId === doc.id) {
      setSelectedDocId(null);
      setDocView(null);
    }
    await refreshAll();
  };

  const handleDeleteImage = async (img: VaultImageItem) => {
    if (!bridge.canWrite) return;
    if (!bridge.hostConfirmsDelete) {
      const ok = await bridge.confirm(tr(locale, 'confirmDeleteImage', img.file), true);
      if (!ok) return;
    }
    const deleted = await bridge.deleteImage(img.file);
    if (!deleted) return;
    imgCacheRef.current.delete(img.file);
    if (activeImage?.file === img.file) setActiveImage(null);
    await refreshAll();
  };

  if (selectedDocId && docView) {
    const doc = docView.document;
    const versions = Array.from(
      new Set([doc.contentVersion ?? 1, ...revisions.map((r) => r.contentVersion ?? 0).filter(Boolean)]),
    ).sort((a, b) => b - a);
    const body = docView.payloads?.body ?? '';
    const curVer = doc.contentVersion ?? doc.headRevision;
    const lines = compareVersion !== undefined && priorBody !== null ? diffLines(priorBody, body) : null;

    return (
      <div className="vault-shell">
        <div className="vault-preview">
          <div className="vault-preview-head">
            <button type="button" className="vault-btn" onClick={() => setSelectedDocId(null)}>
              {tr(locale, 'back')}
            </button>
            <strong>{doc.title}</strong>
            <select
              className="vault-select"
              value={String(curVer)}
              onChange={(e) => {
                setSelectedVersion(Number(e.target.value));
                setCompareVersion(undefined);
              }}
            >
              {versions.map((v) => (
                <option key={v} value={String(v)}>
                  v{v}
                </option>
              ))}
            </select>
            {curVer > 1 && (
              <button
                type="button"
                className="vault-btn"
                onClick={() => setCompareVersion(compareVersion !== undefined ? undefined : curVer - 1)}
              >
                {tr(locale, compareVersion !== undefined ? 'body' : 'changes')}
              </button>
            )}
            <span className="vault-spacer" />
            <button
              type="button"
              className="vault-btn"
              onClick={() => void bridge.attachRef({ docId: doc.id, version: curVer, title: doc.title, intent: 'reference' })}
            >
              {tr(locale, 'reference')}
            </button>
            <button
              type="button"
              className="vault-btn primary"
              onClick={() => void bridge.attachRef({ docId: doc.id, version: curVer, title: doc.title, intent: 'edit' })}
            >
              {tr(locale, 'keepEditing')}
            </button>
            <button
              type="button"
              className="vault-btn"
              onClick={() => void bridge.attachRef({ docId: doc.id, version: curVer, title: doc.title, intent: 'derive' })}
            >
              {tr(locale, 'derive')}
            </button>
            {bridge.canWrite && doc.items?.body?.changed && (
              <button
                type="button"
                className="vault-btn"
                onClick={() =>
                  void bridge.acceptRevision(doc.id).then(() => loadDocPreview(doc.id, selectedVersion, compareVersion))
                }
              >
                {tr(locale, 'acceptChanges')}
              </button>
            )}
          </div>
          <div className="vault-preview-body">
            {lines ? (
              lines.map((line, i) => (
                <div
                  key={i}
                  className={`diff-line ${line.kind === 'add' ? 'diff-add' : line.kind === 'del' ? 'diff-del' : ''}`}
                >
                  {line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  '}
                  {line.text}
                </div>
              ))
            ) : (
              <pre className="vault-pre">{body}</pre>
            )}
          </div>
        </div>
      </div>
    );
  }

  const visibleKinds: KindFilter[] = (
    ['all', 'doc', 'canvas', 'slides', 'web', 'sheet', 'image', 'other'] as KindFilter[]
  ).filter((k) => k === 'all' || k === 'doc' || k === 'canvas' || k === 'image' || counts[k] > 0 || kind === k);

  return (
    <div className="vault-shell" data-testid="artifact-library-plugin">
      <header className="vault-header">
        <div className="vault-head-text">
          <h1 className="vault-title">{tr(locale, 'title')}</h1>
          <p className="vault-subtitle">{tr(locale, 'subtitle')}</p>
        </div>
        <span className="vault-spacer" />
        {context.projectId && (
          <select
            className="vault-select"
            value={scope}
            onChange={(e) => setScope(e.target.value as 'all' | 'project')}
          >
            <option value="all">{tr(locale, 'scopeAll')}</option>
            <option value="project">{tr(locale, 'scopeProject')}</option>
          </select>
        )}
        <input
          type="search"
          className="vault-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tr(locale, 'search')}
        />
      </header>

      <div className="vault-tabs">
        {visibleKinds.map((k) => (
          <button
            key={k}
            type="button"
            className="vault-chip"
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
          >
            <span>{kindLabel(locale, k)}</span>
            <span>{counts[k]}</span>
          </button>
        ))}
        <span className="vault-spacer" />
        <button
          type="button"
          className="vault-chip"
          aria-pressed={status === 'updated'}
          onClick={() => setStatus((s) => (s === 'updated' ? 'all' : 'updated'))}
        >
          {tr(locale, 'filterUpdated')}
        </button>
        <button
          type="button"
          className="vault-chip"
          aria-pressed={status === 'comments'}
          onClick={() => setStatus((s) => (s === 'comments' ? 'all' : 'comments'))}
        >
          {tr(locale, 'filterComments')}
        </button>
        <span className="vault-badge">{tr(locale, 'count', filteredDocs.length + filteredImages.length)}</span>
        {kind === 'image' && (
          <span className="vault-badge">
            {tr(locale, 'usedSpace')} {formatBytes(usedBytes)}
          </span>
        )}
      </div>

      {kind === 'image' && (
        <div className="vault-tabs">
          {(['all', ...CATEGORIES] as const).map((c) => (
            <button
              key={c}
              type="button"
              className="vault-chip"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
            >
              {catLabel(locale, c)}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="vault-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="vault-btn" onClick={() => void refreshAll()}>
            {tr(locale, 'retry')}
          </button>
        </div>
      )}

      {missingEditor && (
        <div className="vault-banner" role="status">
          <span>{tr(locale, 'editorMissing')}</span>
          <button type="button" className="vault-btn primary" onClick={() => void bridge.openMarketplace('workbench')}>
            {tr(locale, 'openMarket')}
          </button>
        </div>
      )}

      <div className="vault-body">
        {filteredDocs.length === 0 && filteredImages.length === 0 ? (
          <div className="vault-empty">
            <strong>{tr(locale, 'empty')}</strong>
            <span>{tr(locale, 'emptyHint')}</span>
          </div>
        ) : (
          <div className="vault-grid">
            {filteredDocs.map((doc) => {
              const dk = kindOf(doc.studioType);
              return (
                <article key={doc.id} className="vault-card">
                  <button type="button" className="vault-card-main" onClick={() => void openDoc(doc)}>
                    <div className="vault-card-band">
                      <span className="vault-badge">{kindLabel(locale, dk)}</span>
                      <span className="vault-badge accent">v{doc.contentVersion ?? doc.headRevision}</span>
                    </div>
                    <div className="vault-card-body">
                      <div className="vault-card-title" title={doc.title}>
                        {doc.title}
                      </div>
                      <div className="vault-card-meta">
                        {doc.studioType !== 'markdown' && <span>{tr(locale, 'itemCount', doc.itemCount)}</span>}
                        {doc.changedCount > 0 && (
                          <span className="vault-badge accent">{tr(locale, 'changedCount', doc.changedCount)}</span>
                        )}
                        {doc.openComments > 0 && (
                          <span className="vault-badge">{tr(locale, 'commentCount', doc.openComments)}</span>
                        )}
                      </div>
                    </div>
                  </button>
                  <div className="vault-card-foot">
                    {doc.studioType === 'markdown' && doc.contentVersion ? (
                      <button
                        type="button"
                        className="vault-btn"
                        onClick={() =>
                          void bridge.attachRef({
                            docId: doc.id,
                            version: doc.contentVersion!,
                            title: doc.title,
                            intent: 'reference',
                          })
                        }
                      >
                        {tr(locale, 'reference')}
                      </button>
                    ) : (
                      <button type="button" className="vault-btn" onClick={() => void openDoc(doc)}>
                        {tr(locale, 'openEditor')}
                      </button>
                    )}
                    {bridge.canWrite && (
                      <button
                        type="button"
                        className="vault-btn danger"
                        onClick={() => void handleDeleteDoc(doc)}
                      >
                        {tr(locale, 'delete')}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}

            {filteredImages.map((img) => (
              <article key={img.file} className="vault-card">
                <button type="button" className="vault-card-main" onClick={() => setActiveImage(img)}>
                  <div className="vault-thumb-wrap">
                    <ImageThumb file={img.file} bridge={bridge} cache={imgCacheRef} />
                  </div>
                  <div className="vault-card-body">
                    <div className="vault-card-title" title={img.prompt || img.file}>
                      {img.prompt || img.file}
                    </div>
                    <div className="vault-card-meta">
                      <span className="vault-badge">{catLabel(locale, img.category)}</span>
                      {img.width && img.height ? <span>{`${img.width}×${img.height}`}</span> : null}
                    </div>
                  </div>
                </button>
              </article>
            ))}
          </div>
        )}
      </div>

      {activeImage && (
        <div className="vault-modal-backdrop" onClick={() => setActiveImage(null)}>
          <div className="vault-modal" onClick={(e) => e.stopPropagation()}>
            <div className="vault-modal-img">
              <ImageThumb file={activeImage.file} bridge={bridge} cache={imgCacheRef} />
            </div>
            <div className="vault-modal-meta">
              <div>
                <strong>{tr(locale, 'promptLabel')}: </strong>
                <span>{activeImage.prompt || tr(locale, 'noPrompt')}</span>
              </div>
              {activeImage.model && (
                <div>
                  <strong>{tr(locale, 'modelLabel')}: </strong>
                  <span>{activeImage.model}</span>
                </div>
              )}
              <div className="vault-tabs" style={{ borderBottom: 'none', paddingBottom: 0 }}>
                {bridge.canWrite && (
                  <label>
                    {tr(locale, 'categoryLabel')}{' '}
                    <select
                      className="vault-select"
                      value={activeImage.category}
                      onChange={(e) => {
                        const next = e.target.value;
                        void bridge.updateImageCategory(activeImage.file, next).then(() => {
                          setActiveImage({ ...activeImage, category: next });
                          return refreshAll();
                        });
                      }}
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {catLabel(locale, c)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <span className="vault-spacer" />
                <button
                  type="button"
                  className="vault-btn primary"
                  onClick={() => {
                    void bridge.attachImagePrompt(`chat-asset://images/${activeImage.file}`);
                    setActiveImage(null);
                  }}
                >
                  {tr(locale, 'askImage')}
                </button>
                {bridge.canWrite && (
                  <button
                    type="button"
                    className="vault-btn danger"
                    onClick={() => void handleDeleteImage(activeImage)}
                  >
                    {tr(locale, 'delete')}
                  </button>
                )}
                <button type="button" className="vault-btn" onClick={() => setActiveImage(null)}>
                  {tr(locale, 'back')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
