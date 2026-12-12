import React, { useEffect, useId, useState } from 'react';
import { Check, Globe, ShieldCheck, UserCircle } from 'lucide-react';
import { useArenaProfile } from '../../../hooks/useArenaData';
import { useTradeActions } from '../../../hooks/useTradeActions';
import { useZeroOvernight } from '../../../hooks/useZeroOvernight';
import { ErrorNotice, LoadingBlock } from '../../ui/QueryState';

/**
 * Public arena identity & account defaults (GET/PUT /api/arena/profile).
 * Lets the signed-in user claim a handle, opt in to leaderboard & human copy-trading,
 * and toggle the default zero-overnight flag for new orders.
 */
export const ProfileSettingsCard: React.FC = () => {
  const profileQuery = useArenaProfile();
  const { updateProfile } = useTradeActions();
  const zero = useZeroOvernight();
  const handleId = useId();
  const profile = profileQuery.data;

  const [handle, setHandle] = useState('');
  const [publicProfile, setPublicProfile] = useState(false);
  const [zeroDefault, setZeroDefault] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!profile || dirty) return;
    setHandle(profile.handle ?? '');
    setPublicProfile(profile.publicProfile);
    setZeroDefault(profile.zeroOvernightDefault);
  }, [profile, dirty]);

  const trimmed = handle.trim();
  const handleValid = trimmed.length === 0 || /^[A-Za-z0-9_]{3,20}$/.test(trimmed);
  const needsHandleForPublic = publicProfile && trimmed.length === 0;

  const hasChanges = Boolean(
    profile &&
      (trimmed !== (profile.handle ?? '') ||
        publicProfile !== profile.publicProfile ||
        zeroDefault !== profile.zeroOvernightDefault),
  );

  const canSave = Boolean(profile) && hasChanges && handleValid && !needsHandleForPublic && !saving;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    const ok = await updateProfile({
      handle: trimmed || null,
      publicProfile,
      zeroOvernightDefault: zeroDefault,
    });
    setSaving(false);
    if (ok) setDirty(false);
  };

  return (
    <section className="tx-panel rounded-xl px-4 py-3" aria-labelledby="profile-settings-title">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22242A] pb-2.5">
        <div className="flex items-center gap-2">
          <UserCircle className="h-4 w-4 text-[#54ADFF]" aria-hidden="true" />
          <h3 id="profile-settings-title" className="text-xs font-extrabold text-[#F0F5F5]">
            公开交易资料与交易偏好
          </h3>
        </div>
        {profile && (
          <span className="font-mono-num text-[10.5px] text-[#757E80]">
            交易员 ID：{profile.traderId}
          </span>
        )}
      </div>

      {profileQuery.isError && !profile ? (
        <ErrorNotice compact error={profileQuery.error} title="个人资料加载失败" onRetry={() => void profileQuery.refetch()} className="mt-3" />
      ) : !profile ? (
        <LoadingBlock label="正在加载资料设置…" className="py-4" />
      ) : (
        <form onSubmit={(e) => void handleSave(e)} className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-4">
            <label htmlFor={handleId} className="mb-1 block text-[11px] font-semibold text-[#C4CCCC]">
              公开昵称（Handle）
            </label>
            <input
              id={handleId}
              type="text"
              value={handle}
              onChange={(e) => {
                setHandle(e.target.value);
                setDirty(true);
              }}
              placeholder="3–20 位字母、数字或下划线"
              maxLength={20}
              autoComplete="off"
              className={`font-mono-num w-full rounded-lg border bg-[#0C0C0F] px-3 py-1.5 text-xs font-bold text-[#F0F5F5] outline-none placeholder:font-sans placeholder:font-normal placeholder:text-[#5D6466] ${
                !handleValid || needsHandleForPublic ? 'border-[#F26682]/70' : 'border-[#2A2D36] focus:border-[#86D99F]'
              }`}
            />
            {!handleValid && (
              <p className="mt-1 text-[10px] font-semibold text-[#F26682]">仅支持 3–20 位字母、数字或下划线</p>
            )}
            {needsHandleForPublic && (
              <p className="mt-1 text-[10px] font-semibold text-[#F26682]">开启公开交易员资料前请先设置昵称</p>
            )}
          </div>

          <div className="space-y-1.5 lg:col-span-6">
            <label className="flex cursor-pointer items-start gap-2 text-[11px] text-[#C4CCCC]">
              <input
                type="checkbox"
                checked={publicProfile}
                onChange={(e) => {
                  setPublicProfile(e.target.checked);
                  setDirty(true);
                }}
                className="mt-0.5 h-3.5 w-3.5 accent-[#86D99F]"
              />
              <span>
                <span className="inline-flex items-center gap-1 font-semibold text-[#F0F5F5]">
                  <Globe className="h-3 w-3 text-[#86D99F]" aria-hidden="true" /> 公开排位成绩并允许他人模拟跟单
                </span>
                <span className="block text-[10px] text-[#757E80]">
                  仅展示昵称与排位账户统计（绝不展示邮箱），开启后将出现在排行榜与交易员跟单列表中。
                </span>
              </span>
            </label>

            <label className="flex cursor-pointer items-start gap-2 text-[11px] text-[#C4CCCC]">
              <input
                type="checkbox"
                checked={zeroDefault}
                onChange={(e) => {
                  setZeroDefault(e.target.checked);
                  setDirty(true);
                }}
                className="mt-0.5 h-3.5 w-3.5 accent-[#86D99F]"
              />
              <span>
                <span className="inline-flex items-center gap-1 font-semibold text-[#F0F5F5]">
                  <ShieldCheck className="h-3 w-3 text-[#54ADFF]" aria-hidden="true" /> 新订单默认开启零过夜
                </span>
                <span className="block text-[10px] text-[#757E80]">{zero.explain}</span>
              </span>
            </label>
          </div>

          <div className="flex justify-end lg:col-span-2">
            <button
              type="submit"
              disabled={!canSave}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#86D99F] px-3.5 py-2 text-xs font-extrabold text-[#0C0C0F] transition hover:bg-[#9BE3B1] disabled:cursor-not-allowed disabled:bg-[#23252C] disabled:text-[#757E80]"
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              {saving ? '保存中…' : '保存设置'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
};
