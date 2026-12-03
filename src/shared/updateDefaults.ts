/**
 * 内置更新源地址：客户装完即用，不需要在设置里填任何东西。
 *
 * 两源都是公开静态地址，检查更新时两个都查、各自独立判定，取版本号最高的那个。
 * 因此只要任意一端发布了新版本，客户端点「检查更新」就能拿到，无需人工同步两边。
 */

/** 自建源：公司服务器上的 /updates/ 目录，由 deploy-all.sh 上线 */
export const DEFAULT_SELF_HOSTED_BASE = 'https://flamehalberd.top/updates/';

/** GitHub 源：Releases 静态直链，随下次发布自动指向最新 Release */
export const DEFAULT_GITHUB_BASE =
  'https://github.com/hehesiyu123456-cyber/z-tools/releases/latest/download/';

/** 源优先级：同版本时靠前者胜出 */
export const DEFAULT_SOURCE_ORDER = ['github', 'selfhosted'] as const;
