import React, { useState, useEffect, useMemo } from 'react';
import {
  Sparkles,
  Image as ImageIcon,
  Zap,
  Brain,
  Check,
  Info,
  RefreshCw,
  Search,
  Cpu,
  Layers,
  Cloud,
  Video,
} from 'lucide-react';
import {
  MODEL_CATEGORIES,
  getModelById,
  getAvailableModels,
  subscribeModels,
  fetchModelsFromApi,
} from '../services/modelsConfig';
import { ModelInfo } from '../types';
import { Locale, t } from '../services/i18n';
import { Modal, ModalHeader, ModalBody, ModalFooter, ModalButton } from './ui/Modal';

interface ModelSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedModelId: string;
  onSelectModel: (modelId: string) => void;
  locale?: Locale;
}

const CategoryIcon: React.FC<{ categoryId: string; className?: string }> = ({
  categoryId,
  className = 'w-5 h-5',
}) => {
  switch (categoryId) {
    case 'recommended':
      return <Sparkles className={`${className} text-amber-400`} />;
    case 'video':
      return <Video className={`${className} text-rose-400`} />;
    case 'image':
      return <ImageIcon className={`${className} text-purple-400`} />;
    case 'fast':
      return <Zap className={`${className} text-emerald-400`} />;
    case 'reasoning':
      return <Brain className={`${className} text-blue-400`} />;
    case 'atlascloud':
      return <Cloud className={`${className} text-sky-400`} />;
    default:
      return <Sparkles className={`${className} text-gray-400`} />;
  }
};

function formatTokens(tokens?: number): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1000000) {
    const m = Math.round(tokens / 100000) / 10;
    return `${m}M tokens`;
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}K tokens`;
  }
  return `${tokens} tokens`;
}

function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/[\s\-_/.,()]+/g, '');
}

function isSubsequenceMatch(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) ni++;
  }
  return ni === needle.length;
}

/**
 * Flexible partial / multi-token / separator-insensitive / fuzzy matcher for model search.
 * Returns a positive relevance score if matched, or 0 if not matched.
 */
function scoreModelSearchMatch(model: ModelInfo, rawQuery: string): number {
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return 1;

  const nameLower = model.name.toLowerCase();
  const idLower = model.id.toLowerCase();
  const descLower = (model.description || '').toLowerCase();
  const apiRaw = (model.apiData as any) || {};
  const metaLower = [
    model.badge || '',
    model.tag || '',
    model.provider || '',
    apiRaw.organization || '',
    apiRaw.familyName || '',
    apiRaw.familyDisplayName || '',
    ...(Array.isArray(apiRaw.categories) ? apiRaw.categories : []),
    ...(Array.isArray(apiRaw.tags) ? apiRaw.tags : []),
  ]
    .join(' ')
    .toLowerCase();

  const normQuery = normalizeSearchText(trimmed);
  const normName = normalizeSearchText(nameLower);
  const normId = normalizeSearchText(idLower);
  const normMeta = normalizeSearchText(metaLower);
  const normDesc = normalizeSearchText(descLower);

  let score = 0;

  // 1. Direct full-query bonuses
  if (idLower === trimmed || nameLower === trimmed) score += 1000;
  else if (nameLower.startsWith(trimmed) || idLower.startsWith(trimmed)) score += 500;
  else if (nameLower.includes(trimmed) || idLower.includes(trimmed)) score += 300;
  else if (normQuery && (normName.includes(normQuery) || normId.includes(normQuery))) score += 220;

  // 2. Multi-token partial match (every token must match somewhere across name/id/meta/desc)
  const tokens = trimmed.split(/[\s\-_/]+/).filter(Boolean);
  if (tokens.length > 0) {
    let allTokensMatched = true;
    let tokenScore = 0;

    for (const token of tokens) {
      const normToken = normalizeSearchText(token);
      if (nameLower.includes(token) || idLower.includes(token)) {
        tokenScore += 100;
      } else if (normToken && (normName.includes(normToken) || normId.includes(normToken))) {
        tokenScore += 80;
      } else if (metaLower.includes(token) || (normToken && normMeta.includes(normToken))) {
        tokenScore += 40;
      } else if (descLower.includes(token) || (normToken && normDesc.includes(normToken))) {
        tokenScore += 15;
      } else {
        allTokensMatched = false;
        break;
      }
    }

    if (allTokensMatched) {
      score += tokenScore;
    }
  }

  // 3. Subsequence fuzzy match on normalized name/id (e.g. "sd25" -> "seedance-2.5", "qie" -> "qwen-image-edit")
  if (score === 0 && normQuery.length >= 2) {
    if (isSubsequenceMatch(normQuery, normName) || isSubsequenceMatch(normQuery, normId)) {
      score = 50;
    }
  }

  return score;
}

const ModelSelectorModal: React.FC<ModelSelectorModalProps> = ({
  isOpen,
  onClose,
  selectedModelId,
  onSelectModel,
  locale,
}) => {
  const [activeTab, setActiveTab] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [models, setModels] = useState<ModelInfo[]>(getAvailableModels());
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  useEffect(() => {
    return subscribeModels(newModels => {
      setModels(newModels);
    });
  }, []);

  useEffect(() => {
    if (isOpen) {
      // Proactively fetch latest models on open
      fetchModelsFromApi().catch(() => {});
    }
  }, [isOpen]);

  const handleSyncClick = async () => {
    setIsSyncing(true);
    setSyncMessage(null);
    try {
      const updated = await fetchModelsFromApi();
      setSyncMessage(locale === 'en' ? `Successfully synced ${updated.length} API models!` : `已成功同步 ${updated.length} 個 API 模型！`);
      setTimeout(() => setSyncMessage(null), 3000);
    } catch (err: any) {
      setSyncMessage(locale === 'en' ? 'Sync failed. Please check your API key.' : '同步失敗，請檢查 API Key');
      setTimeout(() => setSyncMessage(null), 3000);
    } finally {
      setIsSyncing(false);
    }
  };

  const filteredModels = useMemo(() => {
    const hasQuery = Boolean(searchQuery.trim());
    const scored: Array<{ model: ModelInfo; score: number }> = [];

    for (const model of models) {
      // Tab filter
      if (activeTab === 'atlascloud') {
        if (model.provider !== 'atlascloud' && model.category !== 'atlascloud') continue;
      } else if (activeTab === 'video') {
        if (!model.capabilities.supportsVideoOutput && model.category !== 'video') continue;
      } else if (activeTab === 'image') {
        if (!model.capabilities.supportsImageOutput && model.category !== 'image') continue;
      } else if (activeTab === 'recommended') {
        if (!model.capabilities.isRecommended && model.category !== 'recommended') continue;
      } else if (activeTab === 'fast') {
        if (!model.capabilities.isFast && model.category !== 'fast') continue;
      } else if (activeTab === 'reasoning') {
        if (!model.thinking && !model.capabilities.isPro && model.category !== 'reasoning') continue;
      } else if (activeTab !== 'all' && model.category !== activeTab) {
        continue;
      }

      if (hasQuery) {
        const score = scoreModelSearchMatch(model, searchQuery);
        if (score <= 0) continue;
        scored.push({ model, score });
      } else {
        scored.push({ model, score: 0 });
      }
    }

    if (hasQuery) {
      scored.sort((a, b) => b.score - a.score);
    }

    return scored.map(item => item.model);
  }, [models, activeTab, searchQuery]);

  if (!isOpen) return null;

  const currentModel = getModelById(selectedModelId);

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="4xl" tall>
      <ModalHeader
        icon={<Sparkles />}
        tone="brand"
        title={
          <span className="flex items-center gap-2 min-w-0">
            <span className="truncate">{t('model.title', locale)}</span>
            <span className="hidden sm:inline text-xs font-medium px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shrink-0">
              {models.length}
            </span>
          </span>
        }
        subtitle={<span className="hidden sm:inline">{t('model.subtitle', locale)}</span>}
      >
        <button
          onClick={handleSyncClick}
          disabled={isSyncing}
          className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-gray-200 text-xs font-medium rounded-lg border border-gray-700 transition-colors shadow-sm disabled:opacity-50 cursor-pointer"
          title={t('model.syncApi', locale)}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-blue-400' : ''}`} />
          <span className="hidden sm:inline">{isSyncing ? t('model.syncing', locale) : t('model.syncApi', locale)}</span>
        </button>
      </ModalHeader>

      {/* Sync message banner if any */}
      {syncMessage && (
        <div className="px-4 sm:px-6 py-2 bg-blue-950/60 border-b border-blue-800/80 text-xs text-blue-300 flex items-center justify-between animate-fadeIn">
          <span>{syncMessage}</span>
        </div>
      )}

      {/* Search & Tabs Controls */}
      <div className="px-4 sm:px-6 py-2.5 sm:py-3 border-b border-gray-800/80 bg-gray-900/90 space-y-2.5 sm:space-y-3">
        {/* Search bar */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder={t('model.searchPlaceholder', locale)}
            className="w-full pl-9 pr-4 py-2 bg-gray-950 border border-gray-700 rounded-xl text-xs text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 transition-all font-mono"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white text-xs"
            >
              {t('model.clear', locale)}
            </button>
          )}
        </div>

        {/* Category Tabs */}
        <div className="flex items-center gap-2 overflow-x-auto text-xs pb-0.5 scrollbar-thin">
          <button
            onClick={() => setActiveTab('all')}
            className={`px-3 py-1.5 rounded-lg font-medium transition-all whitespace-nowrap flex items-center gap-1.5 ${
              activeTab === 'all'
                ? 'bg-blue-600 text-white shadow-md'
                : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{t('model.allModels', locale)} ({models.length})</span>
          </button>
          {MODEL_CATEGORIES.map(cat => {
            const count = models.filter(m => {
              if (cat.id === 'atlascloud') {
                return m.provider === 'atlascloud' || m.category === 'atlascloud';
              }
              if (cat.id === 'video') {
                return m.capabilities.supportsVideoOutput || m.category === 'video';
              }
              if (cat.id === 'image') {
                return m.capabilities.supportsImageOutput || m.category === 'image';
              }
              if (cat.id === 'recommended') {
                return m.capabilities.isRecommended || m.category === 'recommended';
              }
              if (cat.id === 'fast') {
                return m.capabilities.isFast || m.category === 'fast';
              }
              if (cat.id === 'reasoning') {
                return m.thinking || m.capabilities.isPro || m.category === 'reasoning';
              }
              return m.category === cat.id;
            }).length;

            const catKeyMap: Record<string, string> = {
              recommended: 'model.catRecommended',
              video: 'model.catVideo',
              image: 'model.catImage',
              fast: 'model.catFast',
              reasoning: 'model.catReasoning',
              atlascloud: 'model.catAtlasCloud',
            };
            const label = catKeyMap[cat.id] ? t(catKeyMap[cat.id], locale) : (cat.shortTitle || cat.title);

            return (
              <button
                key={cat.id}
                onClick={() => setActiveTab(cat.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-all whitespace-nowrap ${
                  activeTab === cat.id
                    ? 'bg-blue-600 text-white shadow-md'
                    : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800'
                }`}
              >
                <CategoryIcon categoryId={cat.id} className="w-3.5 h-3.5" />
                <span>{label} ({count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Models List */}
      <ModalBody className="p-6 space-y-4">
        {filteredModels.length === 0 ? (
          <div className="text-center py-12 text-gray-400 space-y-2">
            <Cpu className="w-8 h-8 mx-auto text-gray-500 opacity-60" />
            <div className="text-sm font-medium">{t('model.noMatch', locale)}</div>
            <p className="text-xs text-gray-500">
              {t('model.noMatchHint', locale)}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredModels.map(model => {
              const isSelected = model.id === selectedModelId;
              const inputTokenStr = formatTokens(model.inputTokenLimit);
              const outputTokenStr = formatTokens(model.outputTokenLimit);

              return (
                <div
                  key={model.id}
                  onClick={() => {
                    onSelectModel(model.id);
                    onClose();
                  }}
                  className={`group relative p-4 rounded-xl border transition-all cursor-pointer text-left flex flex-col justify-between ${
                    isSelected
                      ? 'bg-blue-950/40 border-blue-500 shadow-lg shadow-blue-500/10 ring-1 ring-blue-500/40'
                      : 'bg-gray-800/60 border-gray-700/80 hover:bg-gray-800 hover:border-gray-600'
                  }`}
                >
                  <div>
                    {/* Title & Badges */}
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-semibold text-sm text-white group-hover:text-blue-300 transition-colors">
                          {model.name}
                        </span>

                        {model.badge && (
                          <span
                            className={`text-[10px] font-medium px-2 py-0.5 rounded-full border ${
                              model.provider === 'atlascloud'
                                ? 'bg-sky-500/20 text-sky-300 border-sky-500/30'
                                : model.category === 'recommended'
                                ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                                : model.category === 'video' || model.capabilities.supportsVideoOutput
                                ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                                : model.category === 'image'
                                ? 'bg-purple-500/20 text-purple-300 border-purple-500/30'
                                : model.category === 'fast'
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                                : 'bg-blue-500/20 text-blue-300 border-blue-500/30'
                            }`}
                          >
                            {model.badge}
                          </span>
                        )}

                        {model.thinking && (
                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                            🧠 {t('model.thinking', locale)}
                          </span>
                        )}
                      </div>

                      {isSelected ? (
                        <div className="w-5 h-5 rounded-full bg-blue-500 text-white flex items-center justify-center shrink-0">
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </div>
                      ) : (
                        <div className="w-5 h-5 rounded-full border border-gray-600 group-hover:border-gray-400 shrink-0" />
                      )}
                    </div>

                    {/* Official API Description */}
                    <p className="text-xs text-gray-300 line-clamp-2 leading-relaxed mb-3">
                      {model.description}
                    </p>
                  </div>

                  {/* Metadata & API Specs Footer */}
                  <div className="pt-2 border-t border-gray-700/50 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-gray-400 font-mono">
                      <span className="truncate max-w-[200px] text-gray-300">{model.id}</span>
                      {inputTokenStr && (
                        <span className="text-emerald-400 text-[10px] bg-emerald-950/40 px-1.5 py-0.5 rounded border border-emerald-800/40">
                          {t('model.context', locale)}: {inputTokenStr}
                        </span>
                      )}
                    </div>

                    {/* Detailed capabilities chips */}
                    <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                      {model.provider === 'atlascloud' && (
                        <span className="px-1.5 py-0.5 rounded bg-sky-950/60 text-sky-300 border border-sky-800/50">
                          ☁️ Atlas Cloud
                        </span>
                      )}
                      {model.capabilities.supportsVideoOutput && (
                        <span className="px-1.5 py-0.5 rounded bg-rose-950/60 text-rose-300 border border-rose-800/50">
                          🎬 {t('model.videoOutput', locale)}
                        </span>
                      )}
                      {model.capabilities.supportsImageOutput && (
                        <span className="px-1.5 py-0.5 rounded bg-purple-950/60 text-purple-300 border border-purple-800/50">
                          {t('model.imageOutput', locale)}
                        </span>
                      )}
                      {model.capabilities.supportsImageInput && (
                        <span className="px-1.5 py-0.5 rounded bg-blue-950/60 text-blue-300 border border-blue-800/50">
                          {t('model.imageInput', locale)}
                        </span>
                      )}
                      {outputTokenStr && (
                        <span className="px-1.5 py-0.5 rounded bg-gray-700/50 text-gray-300">
                          {t('model.outputLimit', locale)}: {outputTokenStr}
                        </span>
                      )}
                      {model.version && (
                        <span className="ml-auto text-gray-500 text-[9px] font-mono">
                          v{model.version}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </ModalBody>

      <ModalFooter className="justify-between text-xs text-gray-400">
        <div className="flex items-center gap-2">
          <Info className="w-4 h-4 text-blue-400 shrink-0" />
          <span className="truncate">
            {t('model.default', locale)}
            <span className="text-white font-medium ml-1">{currentModel.name}</span>
            <span className="text-gray-500 ml-1 font-mono text-[11px]">({currentModel.id})</span>
          </span>
        </div>
        <ModalButton variant="secondary" onClick={onClose} className="shrink-0">
          {t('model.confirm', locale)}
        </ModalButton>
      </ModalFooter>
    </Modal>
  );
};

export default ModelSelectorModal;
