/**
 * Chinese display copy of the strategy library, keyed by LibraryStrategyDto.strategyId.
 * Written from the rules in each EA's header (mql5/Experts/TradingX/TX_*.mq5); keep them in sync.
 * Unknown ids fall back to the English `name` from the API (strategyDisplayName).
 * `origin` credits where an idea comes from; it is not an endorsement.
 */

export interface StrategyCopy {
  nameZh: string;
  /** Where the idea comes from (credit, not an endorsement). */
  origin: string;
  /** One line for cards. */
  summary: string;
  entry: string;
  stop: string;
  exit: string;
  /** Shown prominently for HIGH / EXTREME strategies. */
  riskNote?: string;
}

export const FAMILY_ZH: Readonly<Record<string, string>> = {
  TREND: '趋势',
  MOMENTUM: '动量',
  BREAKOUT: '突破',
  MEAN_REVERSION: '均值回归',
  MARTINGALE: '马丁',
  GRID: '网格',
};

export const RISK_ZH: Readonly<Record<string, string>> = { MEDIUM: '中风险', HIGH: '高风险', EXTREME: '极高风险' };

export const STRATEGY_COPY: Readonly<Record<string, StrategyCopy>> = {
  'tx-dow-morning': {
    nameZh: '道指欧盘早段',
    origin: 'Trading X，US30 日内时段研究。',
    summary: '美国交易日的欧洲早段尝试做多 US30，美股现金市场开盘前退出。',
    entry: '纽约时间 02:00 的 H1 新柱检查报价和交易日，只尝试一次做多。',
    stop: '按入场附近的 2 倍 ATR(14) 设置保护止损，需满足点差和金额风险限制。',
    exit: '触发保护止损或纽约时间 09:25 起发出平仓指令。',
  },
  'tx-monday-nas': {
    nameZh: '纳指周初时段',
    origin: 'Trading X，NAS100 周初时段研究。',
    summary: '只在周初交易时段尝试做多 NAS100，周一美股尾盘前退出。',
    entry: '周一符合交易日条件时，在策略设定的周初 H1 新柱检查行情与风险，只尝试一次做多。',
    stop: '按入场附近的 2 倍 ATR(14) 设置保护止损，需满足点差和金额风险限制。',
    exit: '触发保护止损或纽约时间周一 15:00 起发出平仓指令。',
  },
  'tx-trend-pullback': {
    nameZh: '黄金趋势回踩',
    origin: 'Trading X 原创实现，顺势回踩交易。',
    summary: '黄金 H1 回踩 EMA20，等待下一根收盘价确认趋势恢复。',
    entry: 'EMA20 位于上行 EMA100 上方，回踩 EMA20 后收盘突破回踩柱高点时做多；做空条件对称。',
    stop: '止损放在两根信号柱极值外，加 0.15 ATR 缓冲，初始距离至少 1 ATR。',
    exit: '收盘跌破多头趋势线或升破空头趋势线时离场；浮盈达 1 ATR 后启用 2.5 ATR 跟踪止损。',
  },
  'tx-asia-range-fade': {
    nameZh: '欧元亚洲时段假突破',
    origin: 'Trading X 原创实现，区间假突破回归。',
    summary: 'EURUSD M15 单侧扫过亚洲时段区间后收回，目标为区间中点。',
    entry: '以 UTC 00:00–06:00 定义区间，随后观察至 10:00。扫过单侧边界超过 0.1 ATR 并收回区间，且到中点的盈亏空间符合要求才入场。',
    stop: '放在扫破柱极值外 0.15 ATR，空头另计点差。',
    exit: '在区间中点止盈。UTC 12:00 起发出平仓指令。',
  },
  'tx-ny-orb-retest': {
    nameZh: '纳指纽约开盘突破回踩',
    origin: 'Trading X 原创实现，Opening Range Breakout 回踩确认。',
    summary: 'NAS100 M15 使用纽约现金市场开盘后首 30 分钟形成的区间，突破后等待单独一根 K 线回踩。',
    entry: '纽约时间 09:30–10:00 定义区间，收盘突破后等待后续 K 线触及原边界并收在突破方向。',
    stop: '止损放在回踩柱极值和原边界外，加 0.15 ATR 缓冲，空头另计点差。',
    exit: '目标为初始风险的 2 倍；纽约时间 12:45 起发出平仓指令。',
  },
  'tx-ema-cross': {
    nameZh: 'EMA 均线交叉',
    origin: '经典快慢 EMA 交叉',
    summary: '只在大趋势方向上做快慢均线交叉。',
    entry: '收盘确认快 EMA 上穿 / 下穿慢 EMA，且价格在趋势 EMA 的同一侧',
    stop: '入场价外若干倍 ATR',
    exit: '反向交叉、止损，或可选的 R 倍数止盈',
  },
  'tx-supertrend': {
    nameZh: 'SuperTrend 翻转',
    origin: 'TradingView 内置 SuperTrend（hl2 ± 倍数 × ATR）',
    summary: 'SuperTrend 方向翻转即反手，只认收盘价。',
    entry: '收盘确认 SuperTrend 方向翻转（可选：只做趋势 EMA 一侧）',
    stop: 'SuperTrend 线外 1 倍 ATR 的硬止损，随线移动；线本身只按收盘触发，避免被影线扫掉',
    exit: 'SuperTrend 反向，或止损',
  },
  'tx-macd-trend': {
    nameZh: 'MACD 趋势',
    origin: '流行的「MACD + 200 EMA」策略（信号线与 TradingView 一致，用 EMA）',
    summary: '顺着趋势 EMA，在零轴另一侧做 MACD 金叉 / 死叉。',
    entry: '价格在趋势 EMA 上方且 MACD 在零轴下方时金叉做多；空头反之',
    stop: '入场价外若干倍 ATR',
    exit: 'MACD 反向交叉、止损，或 R 倍数止盈',
  },
  'tx-ichimoku': {
    nameZh: '一目均衡表云突破',
    origin: '一目均衡表（Ichimoku）',
    summary: '收盘突破云层且转换线在基准线之上时顺势入场。',
    entry: '收盘上穿云顶且转换线高于基准线，或转换线上穿基准线且收盘在云上；空头反之',
    stop: '基准线 / 云边外加 ATR 缓冲，距入场至少 1 倍 ATR',
    exit: '收盘重新穿回基准线，或止损',
  },
  'tx-psar': {
    nameZh: '抛物线 SAR 趋势',
    origin: 'Parabolic SAR（Wilder）',
    summary: 'SAR 翻转时入场，用趋势 EMA 和 ADX 过滤震荡。',
    entry: '收盘确认 SAR 翻到价格另一侧，收盘在趋势 EMA 同侧且 ADX 不低于阈值',
    stop: '上一根 K 线的 SAR（入场时至少 0.5 倍 ATR），每根 K 线跟随 SAR 移动',
    exit: 'SAR 反向翻转，或止损',
  },
  'tx-ut-bot': {
    nameZh: 'UT Bot ATR 追踪',
    origin: 'TradingView 脚本「UT Bot Alerts」（QuantNomad）',
    summary: '收盘穿越 ATR 追踪线即反手。',
    entry: '收盘穿越追踪线（可选：只做趋势 EMA 一侧）',
    stop: '追踪线外 1 倍 ATR 的硬止损，随线移动',
    exit: '收盘到追踪线另一侧，或止损',
  },
  'tx-chandelier': {
    nameZh: '吊灯止损反转',
    origin: 'TradingView 脚本「Chandelier Exit」（everget）',
    summary: '高点 / 低点回撤 N 倍 ATR 的吊灯止损被收盘突破即反手。',
    entry: '收盘突破空头吊灯止损做多，跌破多头吊灯止损做空',
    stop: '己方吊灯止损外 1 倍 ATR 的硬止损，随之移动',
    exit: '方向反转，或止损',
  },
  'tx-adx-dmi': {
    nameZh: 'ADX / DMI 趋势',
    origin: 'Wilder 方向运动指标（DMI + ADX）',
    summary: '在趋势被确认或换边的那根 K 线，顺着领先的 DI 入场。',
    entry: 'ADX 不低于阈值时 DI 交叉，或 ADX 上穿阈值时某条 DI 已经领先',
    stop: '入场价外若干倍 ATR',
    exit: 'DI 反向交叉、止损，或可选的 R 倍数止盈',
  },
  'tx-donchian': {
    nameZh: '唐奇安海龟突破',
    origin: '海龟交易法则「系统 1」',
    summary: '突破 N 根 K 线新高做多、新低做空。',
    entry: '价格突破最近 N 根已收盘 K 线的最高 / 最低价（模拟止损挂单，每根 K 线最多一次）',
    stop: '入场价外 2N（ATR 倍数）',
    exit: '反向突破较短周期的通道，或止损',
  },
  'tx-london-orb': {
    nameZh: '伦敦开盘区间突破',
    origin: '经典开盘区间突破（Opening Range Breakout）',
    summary: '伦敦开盘前形成区间，开盘后突破区间顺势入场，当天了结。',
    entry: '截止时间前价格突破区间外加 ATR 缓冲；同时只持一单，每天每个方向最多一次',
    stop: '区间另一侧',
    exit: 'R 倍数止盈、止损，或到点平仓（不过夜）',
  },
  'tx-squeeze': {
    nameZh: '挤压动量',
    origin: 'TradingView 脚本「Squeeze Momentum Indicator」（LazyBear）',
    summary: '布林带缩进肯特纳通道（挤压）后释放，顺动量方向入场。',
    entry: '挤压持续至少 N 根后在上一根释放：动量为正且上升做多，为负且下降做空',
    stop: '入场价外若干倍 ATR',
    exit: '动量连续两根减弱或变号，或止损',
  },
  'tx-vol-breakout': {
    nameZh: '波动率突破',
    origin: 'Larry Williams 波动率突破',
    summary: '价格突破「今日开盘 ± K × 昨日振幅」时入场，当天了结。',
    entry: '价格穿越今日开盘价 ± K × 昨日日线振幅（模拟止损挂单）；前一日振幅过小则跳过',
    stop: '入场价外 StopK × 昨日振幅',
    exit: '止损，或每日换汇前统一平仓（默认不过夜）',
  },
  'tx-bb-rsi': {
    nameZh: '布林带 + RSI 均值回归',
    origin: '布林带与 RSI 组合的均值回归',
    summary: '价格冲出布林带后收回、RSI 处于极值且趋势不强时反向入场，回到中轨了结。',
    entry: '收盘从下轨下方收回带内，近两根有一根 RSI 超卖，且 ADX 低于阈值；空头反之',
    stop: '最近两根 K 线低点 / 高点外加 ATR 缓冲，距入场至少 0.5 倍 ATR',
    exit: '收盘到达中轨，或止损',
  },
  'tx-rsi2': {
    nameZh: '康纳斯 RSI-2',
    origin: 'Larry Connors 短线均值回归',
    summary: '上升趋势中买急跌、下降趋势中卖急涨，回到短均线就离场。',
    entry: '收盘在 200 均线上方时 RSI(2) 下穿 10 做多；在下方时 RSI(2) 上穿 90 做空',
    stop: '入场价外 3 倍 ATR 的保护止损',
    exit: '收盘回到 5 均线另一侧、持有满 10 根 K 线（时间止损），或止损',
  },
  'tx-stoch-pullback': {
    nameZh: '随机指标回调',
    origin: '随机指标（Stochastic）顺势回调',
    summary: '上升趋势中随机指标超卖后金叉做多，下降趋势中超买后死叉做空。',
    entry: '%K 上穿 %D 且前一根两条线都在超卖区，收盘在趋势 EMA 上方；空头反之',
    stop: '最近 N 根的波段低点 / 高点外加 ATR 缓冲，至少 0.75 倍 ATR',
    exit: 'R 倍数止盈，或止损',
  },
  'tx-martingale': {
    nameZh: '马丁加仓',
    origin: '马丁格尔（Martingale）',
    summary: '逆势每走一格按倍数加仓，回到均价加目标时整篮平仓。',
    entry: '第一层按信号开仓（RSI 反转、EMA 趋势或上一根 K 线方向）',
    stop: '整篮亏损达到分配资金的设定比例即止损；另有服务器端灾难止损和策略回撤熔断',
    exit: '价格回到均价加目标时整篮平仓',
    riskNote: '胜率高、每次赚得少，但偶尔一次亏损可以吞掉几个月甚至全部的盈利。止损只能限制亏损，不能消除它。',
  },
  'tx-grid': {
    nameZh: '对冲网格',
    origin: '网格交易（需要可对冲的账户）',
    summary: '多空各一个篮子，逆向每走一格加一层，回到均价加目标就平掉这一边重新开始。',
    entry: '每根新 K 线多空各开第一层',
    stop: '整体亏损达到分配资金的设定比例时两边全平；另有服务器端灾难止损和策略回撤熔断',
    exit: '某一边价格回到均价加目标时平掉这一边',
    riskNote: '震荡行情里稳定收割，单边行情里持续失血；极端行情可能触发熔断，损失大部分分配资金。',
  },
  'tx-pyramid': {
    nameZh: '趋势金字塔加仓',
    origin: '反马丁：只给盈利的仓位加仓',
    summary: '顺趋势突破入场，每盈利 N 倍 ATR 加一层更小的仓位，整组共用一个追踪止损。',
    entry: '收盘突破唐奇安通道，且方向与趋势 EMA 一致',
    stop: '整组仓位共用一个追踪止损，跟在收盘价后 N 倍 ATR，只朝有利方向移动',
    exit: '追踪止损',
    riskNote: '加仓会放大回撤：趋势突然反转时，整组仓位一起止损。',
  },
};

/** Chinese copy of a strategy, or undefined for ids that are not in the catalog. */
export function strategyCopyOf(strategyId: string | null | undefined): StrategyCopy | undefined {
  const key = (strategyId ?? '').trim().toLowerCase();
  return key ? STRATEGY_COPY[key] : undefined;
}

/** Chinese name when known, otherwise the English name the API sends. */
export function strategyDisplayName(strategyId: string | null | undefined, apiName: string): string {
  return strategyCopyOf(strategyId)?.nameZh ?? (apiName || strategyId || '—');
}

export function familyLabel(family: string | null | undefined): string {
  const key = (family ?? '').toUpperCase();
  return FAMILY_ZH[key] ?? (family || '—');
}

export function riskLabel(risk: string | null | undefined): string {
  const key = (risk ?? '').toUpperCase();
  return RISK_ZH[key] ?? (risk || '—');
}
