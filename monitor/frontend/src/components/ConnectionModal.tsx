import React, { useState } from 'react';
import { CheckCircle2, KeyRound, Server, X, XCircle } from 'lucide-react';
import type { ConnectionConfig } from '../lib/connection';
import { quantApi } from '../lib/api';

interface ConnectionModalProps {
  open: boolean;
  config: ConnectionConfig;
  onClose: () => void;
  onSave: (cfg: ConnectionConfig) => void;
}

export const ConnectionModal: React.FC<ConnectionModalProps> = ({
  open,
  config,
  onClose,
  onSave,
}) => {
  const [apiBaseUrl, setApiBaseUrl] = useState(config.apiBaseUrl);
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  if (!open) return null;

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const h = await quantApi.getHealth({ apiBaseUrl: apiBaseUrl.trim(), apiKey: apiKey.trim() });
      setTestResult({
        ok: true,
        message: `连接成功 · 模式 ${h.mode} · ${h.strategyCount} 策略 · ${h.dotNetRuntime}`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '无法连接后端 API',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-slate-700/80 bg-[#0e1422] p-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-white">连接配置 (.NET 10 伦敦后端)</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              后端 API 地址 (留空默认走当前源 / Vite 本地代理)
            </label>
            <input
              type="text"
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
              placeholder="例如 https://quant-api.yourdomain.com 或 http://localhost:5080"
              className="font-mono-num w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-300">
              <KeyRound className="h-3.5 w-3.5 text-amber-400" />
              Bearer API Key (仅存于当前浏览器 localStorage，不打包进 Netlify 前端)
            </label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="开启 Monitor:Auth:RequireApiKey 时填写"
              className="font-mono-num w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          {testResult && (
            <div
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                testResult.ok
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
              }`}
            >
              {testResult.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
              <span>{testResult.message}</span>
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-between border-t border-slate-800 pt-3">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500 disabled:opacity-50"
          >
            {testing ? '测试中...' : '测试连接 /api/health'}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-xs text-slate-400 hover:text-white"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                onSave({ apiBaseUrl: apiBaseUrl.trim().replace(/\/+$/, ''), apiKey: apiKey.trim() });
                onClose();
              }}
              className="rounded-lg bg-cyan-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
            >
              保存并重连
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
