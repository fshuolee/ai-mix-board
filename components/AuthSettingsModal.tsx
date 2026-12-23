import React, { useState, useEffect } from 'react';
import {
  Key,
  HardDrive,
  FileSpreadsheet,
  Check,
  LogOut,
  LogIn,
  AlertCircle,
  ExternalLink,
  ShieldCheck,
  Terminal,
  Copy,
  ArrowRight,
  Globe,
  Sparkles,
  Database,
  Trash2,
  Cloud,
  Languages,
  Lock,
  UploadCloud,
  DownloadCloud,
} from 'lucide-react';
import { getLocalCacheStats, clearAllLocalImages, LocalCacheStats } from '../services/dbService';
import {
  getCurrentUser,
  getCustomClientId,
  setCustomClientId,
  signInWithGooglePopup,
  refreshGoogleToken,
  initiateOAuthPKCE,
  initiateOAuthImplicit,
  isAuthRefreshWorkerReadyCached,
  signOutGoogle,
  setManualAccessToken,
  tryFetchLocalGcloudToken,
  isLocalEnvironment,
} from '../services/googleAuthService';
import { getEffectiveApiKey, setCustomApiKey } from '../services/geminiService';
import { fetchModelsFromApi } from '../services/modelsConfig';
import {
  getEffectiveAtlasCloudApiKey,
  setCustomAtlasCloudApiKey,
  testAtlasCloudConnection,
  getCorsProxy,
  setCustomCorsProxy,
} from '../services/atlasCloudService';
import {
  getCloudVaultInfo,
  uploadEncryptedVault,
  downloadAndDecryptVault,
  CloudVaultInfo,
} from '../services/keyVaultService';
import { GoogleUserProfile } from '../types';
import { Locale } from '../services/i18n';
import { useConfirm } from './ui/ConfirmDialog';
import { Modal, ModalHeader, ModalBody, ModalFooter, ModalButton } from './ui/Modal';

interface AuthSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: GoogleUserProfile | null;
  onAuthChange: () => void;
  locale?: Locale;
  onToggleLocale?: () => void;
}

const AuthSettingsModal: React.FC<AuthSettingsModalProps> = ({
  isOpen,
  onClose,
  user,
  onAuthChange,
  locale = 'zh-TW',
  onToggleLocale,
}) => {
  const [apiKey, setApiKey] = useState('');
  const [atlasApiKey, setAtlasApiKey] = useState('');
  const [corsProxy, setCorsProxy] = useState('');
  const [clientId, setClientId] = useState('');
  const [manualToken, setManualToken] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [gcloudLoading, setGcloudLoading] = useState(false);
  const [testingAtlas, setTestingAtlas] = useState(false);
  const [atlasTestResult, setAtlasTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [copiedRedirect, setCopiedRedirect] = useState(false);
  const [cacheStats, setCacheStats] = useState<LocalCacheStats>({ count: 0, totalBytes: 0 });
  const [isClearingCache, setIsClearingCache] = useState(false);
  const confirm = useConfirm();
  const [cacheClearedSuccess, setCacheClearedSuccess] = useState(false);
  const [vaultPassphrase, setVaultPassphrase] = useState('');
  const [cloudVaultInfo, setCloudVaultInfo] = useState<CloudVaultInfo | null>(null);
  const [vaultBusy, setVaultBusy] = useState<'upload' | 'download' | null>(null);
  const [vaultStatus, setVaultStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const loadCacheStats = async () => {
    try {
      const stats = await getLocalCacheStats();
      setCacheStats(stats);
    } catch (e) {
      console.warn('Failed to load local cache stats:', e);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setApiKey(getEffectiveApiKey());
      setAtlasApiKey(getEffectiveAtlasCloudApiKey());
      setCorsProxy(getCorsProxy());
      setClientId(getCustomClientId());
      setError(null);
      setAtlasTestResult(null);
      setVaultPassphrase('');
      setVaultStatus(null);
      loadCacheStats();

      if (user?.accessToken && !user.isExpired) {
        getCloudVaultInfo(user.accessToken)
          .then(info => setCloudVaultInfo(info))
          .catch(() => setCloudVaultInfo(null));
      } else {
        setCloudVaultInfo(null);
      }
    }
  }, [isOpen, user?.accessToken, user?.isExpired]);

  const handleUploadVault = async () => {
    if (!user?.accessToken || user.isExpired) {
      setVaultStatus({ ok: false, text: '請先連線 Google 帳號' });
      return;
    }
    if (vaultPassphrase.trim().length < 4) {
      setVaultStatus({ ok: false, text: '同步密碼至少需 4 個字元' });
      return;
    }
    setVaultBusy('upload');
    setVaultStatus(null);
    try {
      // Save locally first so cloud and local stay in sync
      setCustomApiKey(apiKey);
      setCustomAtlasCloudApiKey(atlasApiKey);
      setCustomCorsProxy(corsProxy);
      const info = await uploadEncryptedVault(
        user.accessToken,
        { geminiApiKey: apiKey, atlasApiKey, corsProxy },
        vaultPassphrase
      );
      setCloudVaultInfo(info);
      setVaultPassphrase('');
      setVaultStatus({ ok: true, text: '已加密上傳至 Google Drive' });
      onAuthChange();
    } catch (err: any) {
      setVaultStatus({ ok: false, text: err?.message || '加密上傳失敗' });
    } finally {
      setVaultBusy(null);
    }
  };

  const handleDownloadVault = async () => {
    if (!user?.accessToken || user.isExpired) {
      setVaultStatus({ ok: false, text: '請先連線 Google 帳號' });
      return;
    }
    if (!vaultPassphrase.trim()) {
      setVaultStatus({ ok: false, text: '請輸入同步密碼' });
      return;
    }
    setVaultBusy('download');
    setVaultStatus(null);
    try {
      const restored = await downloadAndDecryptVault(user.accessToken, vaultPassphrase);
      setApiKey(restored.geminiApiKey);
      setAtlasApiKey(restored.atlasApiKey);
      setCorsProxy(restored.corsProxy);
      setCustomApiKey(restored.geminiApiKey);
      setCustomAtlasCloudApiKey(restored.atlasApiKey);
      setCustomCorsProxy(restored.corsProxy);
      void fetchModelsFromApi(restored.geminiApiKey || undefined);
      setVaultPassphrase('');
      const count = [restored.geminiApiKey, restored.atlasApiKey].filter(Boolean).length;
      setVaultStatus({ ok: true, text: `已解密並還原 ${count} 組金鑰` });
      onAuthChange();
    } catch (err: any) {
      setVaultStatus({ ok: false, text: err?.message || '下載解密失敗' });
    } finally {
      setVaultBusy(null);
    }
  };

  if (!isOpen) return null;

  const handleSaveKeys = (e: React.FormEvent) => {
    e.preventDefault();
    setCustomApiKey(apiKey);
    setCustomAtlasCloudApiKey(atlasApiKey);
    setCustomCorsProxy(corsProxy);
    setCustomClientId(clientId);
    void fetchModelsFromApi(apiKey || undefined);
    setSaveSuccess(true);
    setTimeout(() => setSaveSuccess(false), 2000);
    onAuthChange();
  };

  const handleTestAtlas = async () => {
    setTestingAtlas(true);
    setAtlasTestResult(null);
    try {
      const res = await testAtlasCloudConnection(atlasApiKey);
      if (res.success) {
        setAtlasTestResult({
          success: true,
          message: `連線成功！已檢測到 ${res.modelCount || 0} 個可用模型。`,
        });
      } else {
        setAtlasTestResult({
          success: false,
          message: res.error || '連線失敗，請檢查 API Key。',
        });
      }
    } catch (err: any) {
      setAtlasTestResult({
        success: false,
        message: err.message || '連線失敗',
      });
    } finally {
      setTestingAtlas(false);
    }
  };

  const handleClearCache = async () => {
    const choice = await confirm({
      title: '清除本機快取',
      message: '確定要清除所有本機快取的圖片嗎？若尚未同步至 Google Drive，這些圖片將永久遺失。',
      confirmLabel: '清除快取',
      destructive: true,
    });
    if (choice) {
      setIsClearingCache(true);
      try {
        await clearAllLocalImages();
        await loadCacheStats();
        setCacheClearedSuccess(true);
        setTimeout(() => setCacheClearedSuccess(false), 3000);
      } catch (e) {
        console.error('Failed to clear cache:', e);
      } finally {
        setIsClearingCache(false);
      }
    }
  };

  const handleGooglePopupSignIn = async () => {
    setIsSigningIn(true);
    setError(null);
    try {
      if (clientId.trim()) {
        setCustomClientId(clientId);
      }
      if (isAuthRefreshWorkerReadyCached()) {
        await initiateOAuthPKCE(clientId.trim() || undefined, user?.email);
        return;
      }
      await signInWithGooglePopup(clientId.trim() || undefined, user?.email);
      onAuthChange();
      onClose();
    } catch (err: any) {
      if (err?.code === 'POPUP_BLOCKED' || err?.code === 'GIS_NOT_LOADED') {
        if (isAuthRefreshWorkerReadyCached()) {
        void initiateOAuthPKCE(clientId.trim() || undefined, user?.email);
      } else {
        initiateOAuthImplicit(clientId.trim() || undefined, user?.email);
      }
        return;
      }
      setError(err.message || 'Google 登入失敗');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleRefreshToken = async () => {
    setIsRefreshing(true);
    setError(null);
    try {
      if (isLocalEnvironment()) {
        const token = await refreshGoogleToken();
        if (token) {
          onAuthChange();
          return;
        }
      }
      await handleGooglePopupSignIn();
    } catch (err: any) {
      setError(err.message || '重新整理連線失敗');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleOAuthPKCESignIn = async () => {
    setIsSigningIn(true);
    setError(null);
    try {
      if (clientId.trim()) {
        setCustomClientId(clientId);
      }
      await initiateOAuthPKCE(clientId.trim() || undefined);
    } catch (err: any) {
      setError(err.message || 'OAuth PKCE 發起失敗');
      setIsSigningIn(false);
    }
  };

  const handleOAuthImplicitSignIn = () => {
    setIsSigningIn(true);
    setError(null);
    try {
      if (clientId.trim()) {
        setCustomClientId(clientId);
      }
      if (isAuthRefreshWorkerReadyCached()) {
        void initiateOAuthPKCE(clientId.trim() || undefined, user?.email);
      } else {
        initiateOAuthImplicit(clientId.trim() || undefined, user?.email);
      }
    } catch (err: any) {
      setError(err.message || 'OAuth 發起失敗');
      setIsSigningIn(false);
    }
  };

  const handleManualTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualToken.trim()) return;
    setError(null);
    try {
      await setManualAccessToken(manualToken.trim());
      setManualToken('');
      onAuthChange();
      onClose();
    } catch (err: any) {
      setError(err.message || '設定 Token 失敗');
    }
  };

  const handleFetchLocalGcloud = async () => {
    setGcloudLoading(true);
    setError(null);
    try {
      const res = await tryFetchLocalGcloudToken();
      if (res.success) {
        onAuthChange();
        onClose();
      } else {
        setError(res.error || '無法從本地 gcloud 取得有效 Drive Token。');
      }
    } catch (err: any) {
      setError(err.message || 'gcloud 取得失敗');
    } finally {
      setGcloudLoading(false);
    }
  };

  const handleCopyGcloudCmd = () => {
    navigator.clipboard.writeText('gcloud auth login --enable-gdrive-access');
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 2000);
  };

  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'https://fshuolee.github.io';
  const redirectUri = typeof window !== 'undefined' ? window.location.origin + window.location.pathname : 'https://fshuolee.github.io/ai-mix-board/';

  const handleCopyOrigin = () => {
    navigator.clipboard.writeText(originUrl);
    setCopiedOrigin(true);
    setTimeout(() => setCopiedOrigin(false), 2000);
  };

  const handleCopyRedirect = () => {
    navigator.clipboard.writeText(redirectUri);
    setCopiedRedirect(true);
    setTimeout(() => setCopiedRedirect(false), 2000);
  };

  const handleSignOut = () => {
    signOutGoogle();
    onAuthChange();
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" tall busy={isSigningIn || isRefreshing}>
      <ModalHeader
        icon={<ShieldCheck />}
        tone="blue"
        title="帳號與金鑰設定"
        subtitle="Google Drive 同步與 AI 金鑰"
      />

      <ModalBody className="p-4 sm:p-6 space-y-4">
        {error && (
          <div className="p-3.5 bg-red-950/70 border border-red-700 rounded-xl text-red-200 text-xs space-y-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span className="leading-relaxed whitespace-pre-wrap">{error}</span>
            </div>
            {error.includes('--enable-gdrive-access') && (
              <div className="flex items-center justify-between bg-black/50 p-2 rounded-lg border border-red-800/80 font-mono text-[11px] text-gray-200">
                <span>gcloud auth login --enable-gdrive-access</span>
                <button
                  onClick={handleCopyGcloudCmd}
                  className="flex items-center gap-1 px-2 py-0.5 bg-gray-800 hover:bg-gray-700 text-white rounded text-[10px]"
                >
                  <Copy className="w-3 h-3" />
                  <span>{copiedCmd ? '已複製！' : '複製指令'}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Section 1: Google Account Connection Status */}
        <div className="p-3.5 sm:p-4 bg-gray-800/60 border border-gray-700/80 rounded-xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <HardDrive className="w-4 h-4 text-emerald-400 shrink-0" />
              <h3 className="text-sm font-semibold text-white">Google Drive 同步</h3>
            </div>
            {user ? (
              user.isExpired ? (
                <span className="flex items-center gap-1.5 text-[11px] px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 font-medium whitespace-nowrap">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                  連線已過期
                </span>
              ) : (
                <span className="flex items-center gap-1.5 text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-medium whitespace-nowrap">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  已連線
                </span>
              )
            ) : (
              <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-gray-800 text-gray-400 border border-gray-700 font-medium whitespace-nowrap">
                未連線
              </span>
            )}
          </div>

          {user ? (
            <div className="p-3 bg-gray-900/80 rounded-xl border border-gray-700/80 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative shrink-0">
                    {user.picture ? (
                      <img
                        src={user.picture}
                        alt={user.name}
                        className={`w-10 h-10 rounded-full object-cover border ${user.isExpired ? 'border-amber-400' : 'border-gray-600'}`}
                      />
                    ) : (
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-white text-sm ${
                          user.isExpired ? 'bg-amber-600' : 'bg-blue-600'
                        }`}
                      >
                        {user.name.charAt(0).toUpperCase()}
                      </div>
                    )}
                    {user.isExpired && (
                      <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-amber-400 ring-2 ring-gray-900 animate-pulse" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-sm text-white truncate">{user.name}</div>
                    <div className="text-xs text-gray-400 font-mono truncate">{user.email}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {user.isExpired ? (
                    <button
                      onClick={handleRefreshToken}
                      disabled={isRefreshing || isSigningIn}
                      className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-xs font-medium transition-colors shadow-sm whitespace-nowrap cursor-pointer"
                    >
                      {isRefreshing ? (
                        <Sparkles className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <LogIn className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{isRefreshing ? '連線中...' : '重新連線'}</span>
                    </button>
                  ) : (
                    <button
                      onClick={handleRefreshToken}
                      disabled={isRefreshing}
                      className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-gray-200 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
                      title="刷新 Access Token"
                    >
                      <Sparkles className={`w-3.5 h-3.5 shrink-0 ${isRefreshing ? 'animate-spin' : ''}`} />
                      <span>{isRefreshing ? '刷新中...' : '刷新連線'}</span>
                    </button>
                  )}
                  <button
                    onClick={handleSignOut}
                    className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3 py-1.5 bg-red-950/40 hover:bg-red-900/60 border border-red-700/60 text-red-300 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5 shrink-0" />
                    <span>登出</span>
                  </button>
                </div>
              </div>
              {user.isExpired && (
                <p className="text-[11px] text-amber-300/90 bg-amber-950/40 border border-amber-800/60 rounded-lg px-2.5 py-1.5">
                  登入已過期，點擊「重新連線」即可繼續同步。
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {/* Primary OAuth Action Buttons */}
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={handleGooglePopupSignIn}
                  disabled={isSigningIn}
                  className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-gray-700 text-white text-xs font-semibold rounded-lg shadow-md transition-all whitespace-nowrap cursor-pointer"
                >
                  <LogIn className="w-4 h-4 shrink-0" />
                  <span>{isSigningIn ? '連線中...' : 'Google 登入'}</span>
                </button>

                <button
                  onClick={handleOAuthPKCESignIn}
                  disabled={isSigningIn}
                  className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 bg-gray-800 hover:bg-gray-700 disabled:bg-gray-700 text-gray-200 text-xs font-medium rounded-lg border border-gray-700 transition-all whitespace-nowrap cursor-pointer"
                >
                  <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                  <span>跳轉登入</span>
                </button>
              </div>

              {/* Advanced OAuth Client ID Config */}
              <details className="bg-gray-950/60 border border-gray-800 rounded-xl p-3 text-xs">
                <summary className="cursor-pointer text-gray-400 hover:text-gray-200 font-medium select-none">
                  進階：自訂 OAuth Client ID 與備用登入
                </summary>
                <div className="mt-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="googleClientIdField" className="text-xs font-medium text-gray-300 flex items-center gap-1.5">
                      <Globe className="w-3.5 h-3.5 text-blue-400" />
                      <span>OAuth Client ID</span>
                    </label>
                    <a
                      href="https://console.cloud.google.com/apis/credentials?project=deemo-reborn-90033034"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300"
                    >
                      <span>GCP 控制台</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  <input
                    id="googleClientIdField"
                    name="googleClientId"
                    type="text"
                    value={clientId}
                    onChange={e => setClientId(e.target.value)}
                    placeholder="244200756201-xxxx.apps.googleusercontent.com"
                    autoComplete="off"
                    className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white font-mono text-xs placeholder-gray-600 focus:outline-none focus:border-blue-500"
                  />

                  <div className="space-y-1.5 font-mono text-[10px]">
                    <div className="flex items-center justify-between gap-2 bg-black/40 px-2 py-1 rounded">
                      <span className="text-blue-300 truncate min-w-0 flex-1">{originUrl}</span>
                      <button type="button" onClick={handleCopyOrigin} className="text-blue-400 hover:text-blue-300 shrink-0">
                        {copiedOrigin ? '✓ 已複製' : '複製來源'}
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 bg-black/40 px-2 py-1 rounded">
                      <span className="text-blue-300 truncate min-w-0 flex-1">{redirectUri}</span>
                      <button type="button" onClick={handleCopyRedirect} className="text-blue-400 hover:text-blue-300 shrink-0">
                        {copiedRedirect ? '✓ 已複製' : '複製 URI'}
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleOAuthImplicitSignIn}
                    disabled={isSigningIn}
                    className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-gray-300 text-xs rounded-lg border border-gray-700 transition-all"
                  >
                    網址 Token 登入 (備用)
                  </button>
                </div>
              </details>

              {/* gcloud helper prompt (Only shown in local dev) */}
              {isLocalEnvironment() && (
                <div className="p-3 bg-gray-950/60 border border-gray-800 rounded-lg space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-gray-300">
                    <span className="font-semibold flex items-center gap-1.5 text-emerald-400">
                      <Terminal className="w-4 h-4 shrink-0" />
                      本機 gcloud 授權
                    </span>
                    <button
                      onClick={handleCopyGcloudCmd}
                      className="flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300 shrink-0"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{copiedCmd ? '已複製' : '複製指令'}</span>
                    </button>
                  </div>
                  <div className="p-2 bg-black/60 rounded border border-gray-800 font-mono text-[11px] text-emerald-300 overflow-x-auto">
                    gcloud auth login --enable-gdrive-access
                  </div>
                  <button
                    onClick={handleFetchLocalGcloud}
                    disabled={gcloudLoading}
                    className="w-full sm:w-auto flex items-center justify-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-700 text-white text-xs font-semibold rounded-lg shadow-md transition-all"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    <span>{gcloudLoading ? '檢測中...' : '讀取本機 gcloud Token'}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Section 2: Gemini & Atlas Cloud AI API Keys */}
        <form onSubmit={handleSaveKeys} className="p-3.5 sm:p-4 bg-gray-800/60 border border-gray-700/80 rounded-xl space-y-4">
          <input type="text" name="username" autoComplete="username" style={{ display: 'none' }} tabIndex={-1} aria-hidden="true" defaultValue="google-user" />

          {/* Gemini API Key */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="geminiApiKeyInput" className="flex items-center gap-2 text-sm font-semibold text-white">
                <Key className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Gemini API Key</span>
              </label>
              <a
                href="https://aistudio.google.com/app/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 shrink-0"
              >
                <span>取得 Key</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <input
              id="geminiApiKeyInput"
              name="geminiApiKey"
              type="password"
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              placeholder="AIzaSy..."
              autoComplete="current-password"
              className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white font-mono text-sm placeholder-gray-600 focus:outline-none focus:border-blue-500"
            />
          </div>

          {/* Atlas Cloud API Key */}
          <div className="border-t border-gray-700/60 pt-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="atlasApiKeyInput" className="flex items-center gap-2 text-sm font-semibold text-white">
                <Cloud className="w-4 h-4 text-sky-400 shrink-0" />
                <span>Atlas Cloud Key</span>
              </label>
              <a
                href="https://www.atlascloud.ai/"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300 shrink-0"
              >
                <span>官網</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            <input
              id="atlasApiKeyInput"
              name="atlasApiKey"
              type="password"
              value={atlasApiKey}
              onChange={e => {
                setAtlasApiKey(e.target.value);
                setAtlasTestResult(null);
              }}
              placeholder="apikey-xxxxxxxxxxxx"
              autoComplete="current-password"
              className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white font-mono text-sm placeholder-gray-600 focus:outline-none focus:border-sky-500"
            />

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={handleTestAtlas}
                disabled={testingAtlas || !atlasApiKey.trim()}
                className="flex items-center gap-1 px-2.5 py-1 bg-gray-900 hover:bg-gray-700 disabled:opacity-50 text-sky-300 border border-sky-800/50 rounded-lg text-xs transition-colors"
              >
                <Cloud className={`w-3.5 h-3.5 ${testingAtlas ? 'animate-pulse' : ''}`} />
                <span>{testingAtlas ? '測試中...' : '測試連線'}</span>
              </button>

              {atlasTestResult && (
                <span className={`text-xs ${atlasTestResult.success ? 'text-emerald-400' : 'text-red-400'}`}>
                  {atlasTestResult.success ? '✓ ' : '✕ '}
                  {atlasTestResult.message}
                </span>
              )}
            </div>

            {/* Collapsible CORS Proxy */}
            <details className="pt-1 text-xs">
              <summary className="cursor-pointer text-gray-400 hover:text-gray-200 select-none">
                進階：CORS 代理 URL（選填）
              </summary>
              <div className="mt-2">
                <input
                  id="corsProxyInput"
                  name="corsProxy"
                  type="text"
                  value={corsProxy}
                  onChange={e => setCorsProxy(e.target.value)}
                  placeholder="https://my-cors-worker.workers.dev/?url="
                  className="w-full px-3 py-1.5 bg-gray-900 border border-gray-700 rounded-lg text-white font-mono text-xs placeholder-gray-600 focus:outline-none focus:border-sky-500"
                />
              </div>
            </details>
          </div>

          {/* Submit Bar */}
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-gray-700/60">
            <span className="text-xs text-emerald-400 truncate">
              {saveSuccess && '✓ 已儲存'}
            </span>
            <button
              type="submit"
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-lg shadow-md transition-all flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>儲存金鑰</span>
            </button>
          </div>

          {/* E2EE Cloud Vault Sync (AES-256-GCM to Google Drive) */}
          {user && !user.isExpired && (
            <div className="pt-3 border-t border-gray-700/60 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-300">
                  <Lock className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>雲端加密同步 (AES-256)</span>
                </div>
                <span className="text-[11px] text-gray-400">
                  {cloudVaultInfo
                    ? `已有備份${cloudVaultInfo.modifiedTime ? ` · ${new Date(cloudVaultInfo.modifiedTime).toLocaleDateString()}` : ''}`
                    : '尚未備份'}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  value={vaultPassphrase}
                  onChange={e => {
                    setVaultPassphrase(e.target.value);
                    if (vaultStatus) setVaultStatus(null);
                  }}
                  placeholder="輸入同步密碼（僅本機加解密）"
                  autoComplete="off"
                  className="flex-1 min-w-0 px-3 py-1.5 bg-gray-900 border border-gray-700 rounded-lg text-white text-xs placeholder-gray-500 focus:outline-none focus:border-indigo-500"
                />
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleUploadVault}
                    disabled={Boolean(vaultBusy) || vaultPassphrase.trim().length < 4}
                    className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <UploadCloud className="w-3.5 h-3.5 shrink-0" />
                    <span>{vaultBusy === 'upload' ? '加密中...' : '加密上傳'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadVault}
                    disabled={Boolean(vaultBusy) || !cloudVaultInfo || !vaultPassphrase.trim()}
                    className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3 py-1.5 bg-gray-800 hover:bg-gray-700 disabled:opacity-45 text-gray-200 border border-gray-700 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <DownloadCloud className="w-3.5 h-3.5 shrink-0" />
                    <span>{vaultBusy === 'download' ? '解密中...' : '下載還原'}</span>
                  </button>
                </div>
              </div>

              {vaultStatus && (
                <p className={`text-xs ${vaultStatus.ok ? 'text-emerald-400' : 'text-red-400'}`}>
                  {vaultStatus.ok ? '✓ ' : '✕ '}
                  {vaultStatus.text}
                </p>
              )}
            </div>
          )}
        </form>

        {/* Section 3: Local Cache Management */}
        <div className="p-3.5 sm:p-4 bg-gray-800/40 border border-gray-800 rounded-xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <Database className="w-4 h-4 text-purple-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white">本機快取</div>
              <div className="text-xs text-gray-400">
                {cacheStats.count} 張圖片 · {(cacheStats.totalBytes / (1024 * 1024)).toFixed(2)} MB
                {cacheClearedSuccess && <span className="text-emerald-400 ml-2">✓ 已清除</span>}
              </div>
            </div>
          </div>
          <button
            onClick={handleClearCache}
            disabled={isClearingCache || cacheStats.count === 0}
            className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-red-950/60 hover:bg-red-900 border border-red-800/60 disabled:opacity-50 text-red-300 text-xs font-medium rounded-lg transition-colors shrink-0 whitespace-nowrap cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{isClearingCache ? '清除中...' : '清除快取'}</span>
          </button>
        </div>

        {/* Section 4: Interface Language */}
        {onToggleLocale && (
          <div className="p-3.5 sm:p-4 bg-gray-800/40 border border-gray-800 rounded-xl flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <Languages className="w-4 h-4 text-blue-400 shrink-0" />
              <h3 className="text-sm font-semibold text-white">介面語言</h3>
            </div>
            <div className="flex items-center gap-1 p-1 bg-gray-900/80 border border-gray-700/80 rounded-xl">
              <button
                type="button"
                onClick={locale !== 'zh-TW' ? onToggleLocale : undefined}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                  locale === 'zh-TW'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/60 cursor-pointer'
                }`}
              >
                繁體中文
              </button>
              <button
                type="button"
                onClick={locale !== 'en' ? onToggleLocale : undefined}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                  locale === 'en'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/60 cursor-pointer'
                }`}
              >
                English
              </button>
            </div>
          </div>
        )}

        {/* Section 5: Direct Access Token (Collapsed Advanced Fallback) */}
        <details className="p-3.5 bg-gray-800/30 border border-gray-800 rounded-xl text-xs">
          <summary className="cursor-pointer font-medium text-gray-400 hover:text-gray-200 select-none">
            進階：手動貼上 OAuth Access Token
          </summary>
          <form onSubmit={handleManualTokenSubmit} className="flex gap-2 mt-2.5">
            <input type="text" name="username" autoComplete="username" style={{ display: 'none' }} tabIndex={-1} aria-hidden="true" defaultValue="google-user" />
            <input
              id="manualTokenInput"
              name="manualToken"
              type="password"
              value={manualToken}
              onChange={e => setManualToken(e.target.value)}
              placeholder="ya29.a0..."
              autoComplete="current-password"
              className="flex-1 min-w-0 px-3 py-1.5 bg-gray-900 border border-gray-800 rounded-lg text-white font-mono text-xs placeholder-gray-600 focus:outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              disabled={!manualToken.trim()}
              className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors shrink-0"
            >
              套用
            </button>
          </form>
        </details>
      </ModalBody>

      <ModalFooter>
        <ModalButton variant="secondary" onClick={onClose}>
          關閉
        </ModalButton>
      </ModalFooter>
    </Modal>
  );
};

export default AuthSettingsModal;
