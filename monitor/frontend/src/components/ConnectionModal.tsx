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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-[#2C303A] bg-[#15161A] p-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#22242A] pb-3">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-[#86D99F]" />
            <h2 className="text-sm font-extrabold text-[#F0F5F5]">Trading X · 伦敦 .NET 10 后端连接设置</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#757E80] hover:bg-[#23252C] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[#C4CCCC]">
              伦敦后端 HTTPS 地址（留空走默认环境变量或本地代理）
            </label>
            <input
              type="text"
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
              placeholder="例如 https://13-135-237-107.sslip.io"
              className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-2 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#C4CCCC]">
              <KeyRound className="h-3.5 w-3.5 text-[#F2C366]" />
              Bearer API Key（仅存当前浏览器 localStorage，不打包进 Netlify 前端）
            </label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="开启鉴权时填写"
              className="font-mono-num w-full rounded-lg border border-[#2A2D36] bg-[#0C0C0F] px-3 py-2 text-xs text-[#F0F5F5] focus:border-[#86D99F] focus:outline-none"
            />
          </div>

          {testResult && (
            <div
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                testResult.ok
                  ? 'border-[#86D99F]/40 bg-[#121D18] text-[#86D99F]'
                  : 'border-[#F26682]/40 bg-[#231418] text-[#F26682]'
              }`}
            >
              {testResult.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
              <span>{testResult.message}</span>
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-between border-t border-[#22242A] pt-3">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="rounded-lg border border-[#2A2D36] bg-[#1C1E23] px-3 py-1.5 text-xs font-bold text-[#F0F5F5] hover:border-[#86D99F] disabled:opacity-50"
          >
            {testing ? '测试中...' : '测试连接 /api/health'}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-xs text-[#757E80] hover:text-white"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                onSave({ apiBaseUrl: apiBaseUrl.trim().replace(/\/+$/, ''), apiKey: apiKey.trim() });
                onClose();
              }}
              className="rounded-lg bg-[#86D99F] px-4 py-1.5 text-xs font-extrabold text-[#0C0C0F] hover:bg-[#9ee5b4]"
            >
              保存并重连
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
