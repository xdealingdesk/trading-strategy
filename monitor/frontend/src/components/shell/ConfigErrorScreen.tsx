import React from 'react';
import { Settings } from 'lucide-react';

interface ConfigErrorScreenProps {
  problems: readonly string[];
}

/**
 * Shown instead of the application when the build is missing required VITE_* variables (see lib/env.ts).
 * It lists variable NAMES only, never values.
 */
export const ConfigErrorScreen: React.FC<ConfigErrorScreenProps> = ({ problems }) => (
  <div className="flex min-h-screen items-center justify-center bg-[#111214] p-6">
    <div role="alert" className="w-full max-w-lg rounded-2xl border border-[#F26682]/40 bg-[#15161A] p-6">
      <div className="flex items-center gap-2 text-[#F26682]">
        <Settings className="h-5 w-5" />
        <h1 className="text-base font-extrabold">Trading X 配置错误，应用未启动</h1>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-[#C4CCCC]">
        当前构建缺少必需的环境变量。请在部署平台（Netlify 环境变量）或本地 .env 文件中补全后重新构建：
      </p>
      <ul className="mt-3 list-disc space-y-1.5 pl-5 text-xs text-[#F0F5F5]">
        {problems.map((problem) => (
          <li key={problem}>{problem}</li>
        ))}
      </ul>
      <p className="mt-4 text-[11px] leading-relaxed text-[#757E80]">
        变量说明见仓库 monitor/frontend/.env.example。VITE_ 开头的变量会被打包进浏览器代码，只能填写公开值，切勿填入任何密钥。
      </p>
    </div>
  </div>
);
